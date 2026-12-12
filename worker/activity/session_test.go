package activity

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	temporalactivity "go.temporal.io/sdk/activity"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/workflow"

	"github.com/dangtrivan15/choruskube/worker/callback"
	"github.com/dangtrivan15/choruskube/worker/credential"
	"github.com/dangtrivan15/choruskube/worker/executor"
	"github.com/dangtrivan15/choruskube/worker/workload"
)

// fakeSessions is the workload API's session routes, recording each call.
type fakeSessions struct {
	mu sync.Mutex

	claimID     uuid.UUID // zero = 204
	claimedWork workload.SessionWork
	claimedSpec string
	getFn       func(call int) *workload.SessionState
	gets        int
	abandonOK   bool
	abandoned   bool

	created   *workload.CreateSessionParams
	createdID uuid.UUID
	pod       string
	deadlines []time.Time
	ended     []uuid.UUID

	bySession uuid.UUID // zero = the execution is on no session
	byErr     error     // what SessionByExecution fails with, when set
	// endReturns is what EndSessionForExecution reports; false means it had nothing to end.
	endReturns *bool
}

func (f *fakeSessions) CreateSession(_ context.Context, _ uuid.UUID, p workload.CreateSessionParams) (uuid.UUID, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.created = &p
	f.createdID = uuid.New()
	return f.createdID, nil
}

func (f *fakeSessions) ClaimSession(_ context.Context, _ uuid.UUID, spec string, _ uuid.UUID, w workload.SessionWork) (uuid.UUID, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.claimedSpec, f.claimedWork = spec, w
	return f.claimID, f.claimID != uuid.Nil, nil
}

func (f *fakeSessions) GetSession(context.Context, uuid.UUID, uuid.UUID) (*workload.SessionState, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.gets++
	st := f.getFn(f.gets)
	if st == nil {
		return nil, errors.New("transient")
	}
	return st, nil
}

func (f *fakeSessions) AbandonSession(context.Context, uuid.UUID, uuid.UUID, uuid.UUID) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.abandoned = true
	return f.abandonOK, nil
}

func (f *fakeSessions) SetSessionPod(_ context.Context, _, _ uuid.UUID, pod string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.pod = pod
	return nil
}

func (f *fakeSessions) MoveSessionDeadline(_ context.Context, _, _ uuid.UUID, d time.Time) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.deadlines = append(f.deadlines, d)
	return nil
}

func (f *fakeSessions) EndSessionForExecution(_ context.Context, _, execID uuid.UUID) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.ended = append(f.ended, execID)
	if f.endReturns != nil {
		return *f.endReturns, nil
	}
	return true, nil
}

func (f *fakeSessions) SessionByExecution(context.Context, uuid.UUID, uuid.UUID) (uuid.UUID, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.byErr != nil {
		return uuid.Nil, false, f.byErr
	}
	return f.bySession, f.bySession != uuid.Nil, nil
}

// sessionExecutor is a mockExecutor that also implements executor.SessionExecutor.
type sessionExecutor struct {
	*mockExecutor
	extended []time.Time
	cleaned  []uuid.UUID
	logsOf   []uuid.UUID
}

func (s *sessionExecutor) ExtendDeadline(_ context.Context, _, _, _ uuid.UUID, d time.Time) error {
	s.extended = append(s.extended, d)
	return nil
}

func (s *sessionExecutor) SessionLogs(_ context.Context, _, _, id uuid.UUID, tail int) (string, error) {
	s.logsOf = append(s.logsOf, id)
	return "pod logs", nil
}

func (s *sessionExecutor) CleanupSession(_ context.Context, _, _, id uuid.UUID) error {
	s.cleaned = append(s.cleaned, id)
	return nil
}

type sessionRig struct {
	acts       *Activities
	sessions   *fakeSessions
	exec       *sessionExecutor
	params     ExecuteAINodeFromSnapshotParams
	executed   []executor.ExecutionParams
	completed  []workload.CompleteParams
	heartbeats int
}

func newSessionRig(t *testing.T) *sessionRig {
	t.Helper()
	runID := uuid.New()
	original := activityInfo
	activityInfo = func(context.Context) temporalactivity.Info {
		return temporalactivity.Info{
			WorkflowExecution:   workflow.Execution{ID: "choruskube-run-" + runID.String()},
			StartToCloseTimeout: 10 * time.Minute,
			HeartbeatTimeout:    time.Minute,
		}
	}
	t.Cleanup(func() { activityInfo = original })

	captured := map[string]interface{}{}
	acts := newTestActivities(t, &captured)
	rig := &sessionRig{acts: acts, sessions: &fakeSessions{}}
	rig.exec = &sessionExecutor{mockExecutor: &mockExecutor{
		executeFn: func(_ context.Context, p executor.ExecutionParams) (executor.ExecutionResult, error) {
			rig.executed = append(rig.executed, p)
			return executor.ExecutionResult{PodName: "agent-new", JobSecretHash: "fresh-hash"}, nil
		},
	}}
	acts.executor = rig.exec
	acts.sessions = rig.sessions
	acts.client.(*mockWorkloadClient).completeFn = func(_ context.Context, p workload.CompleteParams) error {
		rig.completed = append(rig.completed, p)
		return nil
	}
	rig.params = ExecuteAINodeFromSnapshotParams{
		Identity: Identity{NodeExecutionID: uuid.New(), RunID: runID, TemplateNodeID: uuid.New()},
		Node:     Node{ExecutorType: "ai", Runtime: testRuntime, ModelVendor: testModelVendor, PromptTemplate: "p"},
	}

	origWait, origPoll := handoverWait, handoverPoll
	handoverWait, handoverPoll = 200*time.Millisecond, time.Millisecond
	t.Cleanup(func() { handoverWait, handoverPoll = origWait, origPoll })
	origBeat := recordHeartbeat
	recordHeartbeat = func(context.Context, ...interface{}) { rig.heartbeats++ }
	t.Cleanup(func() { recordHeartbeat = origBeat })
	return rig
}

// requireStoppedDuringHandover asserts the activity gave the node up for good, launching nothing.
func (r *sessionRig) requireStoppedDuringHandover(t *testing.T, err error) {
	t.Helper()
	var app *temporal.ApplicationError
	require.ErrorAs(t, err, &app)
	assert.True(t, app.NonRetryable(), "a stopped node must not be retried onto a new pod")
	assert.Equal(t, "SessionEndedDuringHandover", app.Type())
	assert.Empty(t, r.executed, "a stopped node gets no new pod")
	assert.Empty(t, r.completed)
	assert.Empty(t, r.exec.cleaned, "the stop already deleted the pod")
}

func (r *sessionRig) run(t *testing.T) {
	t.Helper()
	_, err := r.acts.ExecuteAINodeFromSnapshot(context.Background(), r.params)
	requirePending(t, err)
}

func TestExecute_ClaimsAndHandsOver(t *testing.T) {
	rig := newSessionRig(t)
	exec := rig.params.Identity.NodeExecutionID
	rig.sessions.claimID = uuid.New()
	rig.sessions.getFn = func(call int) *workload.SessionState {
		s := &workload.SessionState{State: "busy", PodName: "agent-warm", BoundNodeExecutionID: &exec}
		if call >= 3 {
			s.WorkAcknowledged, s.WorkSecretHash = true, "pod-minted-hash"
		}
		return s
	}

	rig.run(t)

	assert.Empty(t, rig.executed, "a claimed pod launches nothing")
	assert.Equal(t, 3, rig.sessions.gets)
	require.Len(t, rig.completed, 1)
	assert.Equal(t, "agent-warm", rig.completed[0].PodName)
	assert.Equal(t, "pod-minted-hash", rig.completed[0].JobSecretHash)
	assert.Len(t, rig.sessions.deadlines, 1)
	assert.Equal(t, rig.sessions.deadlines, rig.exec.extended)
	assert.WithinDuration(t, time.Now().Add(10*time.Minute+executor.LogGrace+DefaultIdleLimit), rig.sessions.deadlines[0], 5*time.Second)

	raw, err := json.Marshal(rig.sessions.claimedWork)
	require.NoError(t, err)
	assert.NotContains(t, string(raw), "JOB_SECRET")
	assert.Equal(t, exec.String(), rig.sessions.claimedWork.Config["node_execution_id"])
	assert.Contains(t, rig.sessions.claimedWork.Env, "CHORUSKUBE_MODEL_BASE_URL")
	assert.Len(t, rig.sessions.claimedSpec, 64)
}

func TestExecute_HandoverTimeoutLaunches(t *testing.T) {
	rig := newSessionRig(t)
	exec := rig.params.Identity.NodeExecutionID
	warm := uuid.New()
	rig.sessions.claimID = warm
	rig.sessions.abandonOK = true
	rig.sessions.getFn = func(int) *workload.SessionState {
		return &workload.SessionState{State: "busy", BoundNodeExecutionID: &exec}
	}

	rig.run(t)

	assert.True(t, rig.sessions.abandoned)
	assert.Equal(t, []uuid.UUID{warm}, rig.exec.cleaned, "the unresponsive pod is deleted")
	require.Len(t, rig.executed, 1)
	require.NotNil(t, rig.executed[0].Session)
	assert.Equal(t, "agent-new", rig.sessions.pod)
}

func TestExecute_AbandonConflictThatAcknowledgedContinuesAsClaim(t *testing.T) {
	rig := newSessionRig(t)
	exec := rig.params.Identity.NodeExecutionID
	rig.sessions.claimID = uuid.New()
	rig.sessions.abandonOK = false
	rig.sessions.getFn = func(int) *workload.SessionState {
		return &workload.SessionState{PodName: "agent-warm", BoundNodeExecutionID: &exec, WorkAcknowledged: false}
	}
	// The acknowledgement lands between the last poll and the abandon.
	acked := &workload.SessionState{PodName: "agent-warm", BoundNodeExecutionID: &exec, WorkAcknowledged: true, WorkSecretHash: "h"}
	base := rig.sessions.getFn
	rig.sessions.getFn = func(call int) *workload.SessionState {
		if rig.sessions.abandoned {
			return acked
		}
		return base(call)
	}

	rig.run(t)

	assert.Empty(t, rig.executed)
	require.Len(t, rig.completed, 1)
	assert.Equal(t, "h", rig.completed[0].JobSecretHash)
	assert.Empty(t, rig.exec.cleaned)
}

// Only DeleteAgentJob for this execution ends a session bound to it that never acknowledged: the
// pod's own end refuses such a row, and a claim cannot rebind a busy one.
func TestExecute_StoppedDuringHandoverFailsAtOnceWithoutLaunching(t *testing.T) {
	rig := newSessionRig(t)
	exec := rig.params.Identity.NodeExecutionID
	rig.sessions.claimID = uuid.New()
	rig.sessions.getFn = func(call int) *workload.SessionState {
		if call >= 3 {
			return &workload.SessionState{State: "ended", BoundNodeExecutionID: &exec}
		}
		return &workload.SessionState{State: "busy", BoundNodeExecutionID: &exec}
	}

	_, err := rig.acts.ExecuteAINodeFromSnapshot(context.Background(), rig.params)

	rig.requireStoppedDuringHandover(t, err)
	assert.Equal(t, 3, rig.sessions.gets, "polling stops at the first read of the ended session")
	assert.False(t, rig.sessions.abandoned)
}

func TestExecute_StoppedJustBeforeTheAbandonFailsWithoutLaunching(t *testing.T) {
	rig := newSessionRig(t)
	exec := rig.params.Identity.NodeExecutionID
	rig.sessions.claimID = uuid.New()
	rig.sessions.abandonOK = false
	rig.sessions.getFn = func(int) *workload.SessionState {
		if rig.sessions.abandoned {
			return &workload.SessionState{State: "ended", BoundNodeExecutionID: &exec}
		}
		return &workload.SessionState{State: "busy", BoundNodeExecutionID: &exec}
	}

	_, err := rig.acts.ExecuteAINodeFromSnapshot(context.Background(), rig.params)

	rig.requireStoppedDuringHandover(t, err)
	assert.True(t, rig.sessions.abandoned)
}

func TestExecute_HandoverWaitHeartbeatsSoACancelReachesIt(t *testing.T) {
	rig := newSessionRig(t)
	exec := rig.params.Identity.NodeExecutionID
	rig.sessions.claimID = uuid.New()
	rig.sessions.getFn = func(call int) *workload.SessionState {
		s := &workload.SessionState{State: "busy", PodName: "agent-warm", BoundNodeExecutionID: &exec}
		if call >= 3 {
			s.WorkAcknowledged, s.WorkSecretHash = true, "h"
		}
		return s
	}

	rig.run(t)

	assert.GreaterOrEqual(t, rig.heartbeats, rig.sessions.gets, "every poll heartbeats")
}

func TestExecute_NoClaimLaunchesSession(t *testing.T) {
	rig := newSessionRig(t)
	exec := rig.params.Identity.NodeExecutionID

	rig.run(t)

	require.NotNil(t, rig.sessions.created)
	assert.Equal(t, exec, rig.sessions.created.FirstNodeExecutionID)
	require.Len(t, rig.executed, 1)
	launch := rig.executed[0].Session
	require.NotNil(t, launch)
	assert.Equal(t, rig.sessions.createdID, launch.ID)
	assert.Len(t, launch.Token, 64)
	assert.Equal(t, executor.HashSecret(launch.Token), rig.sessions.created.TokenHash)
	assert.NotEmpty(t, rig.executed[0].JobSecret, "the first node keeps its Worker-minted secret")
	assert.Equal(t, "agent-new", rig.sessions.pod)
	require.Len(t, rig.completed, 1)
	assert.Equal(t, "fresh-hash", rig.completed[0].JobSecretHash)
}

func TestExecute_IdleLimitReachesTheLaunchedPodAndItsDeadline(t *testing.T) {
	rig := newSessionRig(t)
	rig.acts.SetIdleLimit(20 * time.Second)

	rig.run(t)

	require.Len(t, rig.executed, 1)
	launched := rig.executed[0]
	assert.Equal(t, "20", launched.Environment["CHORUSKUBE_SESSION_IDLE_SECONDS"])
	want := time.Now().Add(10*time.Minute + executor.LogGrace + 20*time.Second)
	require.NotNil(t, launched.Session)
	assert.WithinDuration(t, want, launched.Session.Deadline, 5*time.Second)
	require.NotNil(t, rig.sessions.created)
	assert.WithinDuration(t, want, rig.sessions.created.DeadlineAt, 5*time.Second)
	assert.NotContains(t, rig.sessions.claimedWork.Env, "CHORUSKUBE_SESSION_IDLE_SECONDS",
		"the pod reads its idle limit once, at launch")
}

func TestExecute_IdleLimitDefaultsToFiveMinutes(t *testing.T) {
	rig := newSessionRig(t)

	rig.run(t)

	require.Len(t, rig.executed, 1)
	assert.Equal(t, "300", rig.executed[0].Environment["CHORUSKUBE_SESSION_IDLE_SECONDS"])
}

func TestExecute_HandoverDeadlineUsesTheIdleLimit(t *testing.T) {
	rig := newSessionRig(t)
	rig.acts.SetIdleLimit(20 * time.Second)
	exec := rig.params.Identity.NodeExecutionID
	rig.sessions.claimID = uuid.New()
	rig.sessions.getFn = func(int) *workload.SessionState {
		return &workload.SessionState{PodName: "agent-warm", BoundNodeExecutionID: &exec, WorkAcknowledged: true, WorkSecretHash: "h"}
	}

	rig.run(t)

	require.Len(t, rig.sessions.deadlines, 1)
	assert.WithinDuration(t, time.Now().Add(10*time.Minute+executor.LogGrace+20*time.Second), rig.sessions.deadlines[0], 5*time.Second)
	assert.Equal(t, rig.sessions.deadlines, rig.exec.extended)
}

func TestSetIdleLimit_KeepsWholeSecondsAndRefusesLessThanOne(t *testing.T) {
	acts := NewWithExecutor(&mockWorkloadClient{}, &mockExecutor{}, callback.NewHashCache())
	assert.Equal(t, DefaultIdleLimit, acts.idleLimit)

	acts.SetIdleLimit(1500 * time.Millisecond)
	assert.Equal(t, time.Second, acts.idleLimit, "the pod counts whole seconds, and the deadline must agree with it")

	acts.SetIdleLimit(0)
	assert.Equal(t, time.Second, acts.idleLimit, "a limit under a second would end every pod the moment it idles")
}

func TestParseIdleLimit(t *testing.T) {
	for raw, want := range map[string]time.Duration{"": DefaultIdleLimit, "20s": 20 * time.Second, "10m": 10 * time.Minute} {
		got, err := ParseIdleLimit(raw)
		require.NoError(t, err, raw)
		assert.Equal(t, want, got, raw)
	}
	for _, raw := range []string{"soon", "0s", "-1m", "1500ms", "20"} {
		_, err := ParseIdleLimit(raw)
		require.Error(t, err, raw)
		assert.Contains(t, err.Error(), IdleLimitEnv, raw)
	}
}

func TestExecute_ScriptNodeUsesSessionsToo(t *testing.T) {
	rig := newSessionRig(t)
	rig.params.Node.ExecutorType = "script"
	rig.params.Node.ModelVendor = ""

	rig.run(t)

	require.NotNil(t, rig.sessions.created)
	require.Len(t, rig.executed, 1)
	assert.NotNil(t, rig.executed[0].Session)
}

func TestExecute_TransientReadErrorDuringHandoverIsRetried(t *testing.T) {
	rig := newSessionRig(t)
	exec := rig.params.Identity.NodeExecutionID
	rig.sessions.claimID = uuid.New()
	rig.sessions.getFn = func(call int) *workload.SessionState {
		if call == 1 {
			return nil // served as an error by the fake
		}
		return &workload.SessionState{PodName: "agent-warm", BoundNodeExecutionID: &exec, WorkAcknowledged: true, WorkSecretHash: "h"}
	}

	rig.run(t)

	assert.Empty(t, rig.executed)
	require.Len(t, rig.completed, 1)
}

// A launch that fails ends the session row it just created, so no busy row stays bound to the node.
func TestExecute_FailedLaunchEndsTheSessionAndFails(t *testing.T) {
	rig := newSessionRig(t)
	exec := rig.params.Identity.NodeExecutionID
	rig.exec.mockExecutor.executeFn = func(context.Context, executor.ExecutionParams) (executor.ExecutionResult, error) {
		return executor.ExecutionResult{}, errors.New("no capacity")
	}

	_, err := rig.acts.ExecuteAINodeFromSnapshot(context.Background(), rig.params)

	require.Error(t, err)
	assert.Contains(t, err.Error(), "no capacity")
	assert.Equal(t, []uuid.UUID{exec}, rig.sessions.ended)
	assert.Empty(t, rig.sessions.pod, "no pod is recorded for a launch that failed")
	assert.Empty(t, rig.completed)
}

// A registry that cannot be read for the whole wait is treated like a pod that never answered: the
// claim is abandoned and the node launches.
func TestExecute_PersistentReadErrorsAbandonTheClaimAndLaunch(t *testing.T) {
	rig := newSessionRig(t)
	warm := uuid.New()
	rig.sessions.claimID = warm
	rig.sessions.abandonOK = true
	rig.sessions.getFn = func(int) *workload.SessionState { return nil }

	rig.run(t)

	assert.True(t, rig.sessions.abandoned)
	assert.Equal(t, []uuid.UUID{warm}, rig.exec.cleaned)
	require.Len(t, rig.executed, 1)
}

// An abandon that lost, followed by a state that is neither handed over nor stopped, leaves the
// claim unusable: the node launches rather than waiting on a pod that is not going to answer.
func TestExecute_AbandonConflictInAnyOtherStateLaunches(t *testing.T) {
	rig := newSessionRig(t)
	rig.sessions.claimID = uuid.New()
	rig.sessions.abandonOK = false
	other := uuid.New()
	rig.sessions.getFn = func(int) *workload.SessionState {
		return &workload.SessionState{State: "busy", BoundNodeExecutionID: &other}
	}

	rig.run(t)

	require.Len(t, rig.executed, 1)
	assert.Empty(t, rig.exec.cleaned, "the pod now serves another node and must stay")
}

func TestExecute_AbandonConflictThenUnreadableSessionFails(t *testing.T) {
	rig := newSessionRig(t)
	rig.sessions.claimID = uuid.New()
	rig.sessions.abandonOK = false
	rig.sessions.getFn = func(int) *workload.SessionState { return nil }

	_, err := rig.acts.ExecuteAINodeFromSnapshot(context.Background(), rig.params)

	require.Error(t, err)
	assert.Contains(t, err.Error(), "read session")
	assert.Empty(t, rig.executed)
}

func TestExecute_CancelDuringHandoverWaitStopsIt(t *testing.T) {
	rig := newSessionRig(t)
	exec := rig.params.Identity.NodeExecutionID
	rig.sessions.claimID = uuid.New()
	rig.sessions.getFn = func(int) *workload.SessionState {
		return &workload.SessionState{State: "busy", BoundNodeExecutionID: &exec}
	}
	handoverWait, handoverPoll = time.Minute, 50*time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(20*time.Millisecond, cancel)

	_, err := rig.acts.ExecuteAINodeFromSnapshot(ctx, rig.params)

	require.ErrorIs(t, err, context.Canceled)
	assert.False(t, rig.sessions.abandoned)
	assert.Empty(t, rig.executed)
}

func TestLaunchSpec_StableAndSensitive(t *testing.T) {
	base := &workload.PrepareResponse{
		Image: "img", EnableDocker: true, DindImage: "dind", AgentMemoryRequest: "1Gi",
		DindMemoryRequest: "2Gi", MemoryCeilingExempt: true, Namespace: "ns", ServiceAccount: "sa",
	}
	want := launchSpec(base, "rt", nil)
	assert.Equal(t, want, launchSpec(base, "rt", nil))

	mutations := map[string]func(p *workload.PrepareResponse){
		"image":        func(p *workload.PrepareResponse) { p.Image = "x" },
		"enableDocker": func(p *workload.PrepareResponse) { p.EnableDocker = false },
		"dindImage":    func(p *workload.PrepareResponse) { p.DindImage = "x" },
		"agentMem":     func(p *workload.PrepareResponse) { p.AgentMemoryRequest = "x" },
		"dindMem":      func(p *workload.PrepareResponse) { p.DindMemoryRequest = "x" },
		"exempt":       func(p *workload.PrepareResponse) { p.MemoryCeilingExempt = false },
		"namespace":    func(p *workload.PrepareResponse) { p.Namespace = "x" },
		"serviceAcct":  func(p *workload.PrepareResponse) { p.ServiceAccount = "x" },
	}
	for name, mutate := range mutations {
		p := *base
		mutate(&p)
		assert.NotEqual(t, want, launchSpec(&p, "rt", nil), name)
	}
	assert.NotEqual(t, want, launchSpec(base, "other", nil), "runtime")
}

// A pod keeps the registry login it was launched with as its Docker client config, so a node whose
// login names another registry or user must not reuse it. The password stays out: the spec is
// stored in the registry, and a hash of a weak password can be brute-forced.
func TestExecute_LaunchSpecFollowsTheRegistryLogin(t *testing.T) {
	specWith := func(reg *credential.Registry) string {
		rig := newSessionRig(t)
		rig.acts.SetCredentials(&fakeCredentials{agent: credential.Agent{Registry: reg}})
		rig.run(t)
		return rig.sessions.claimedSpec
	}
	base := specWith(&credential.Registry{Host: "reg.example", Username: "u1", Password: "p1"})

	assert.NotEqual(t, base, specWith(nil), "no login")
	assert.NotEqual(t, base, specWith(&credential.Registry{Host: "other.example", Username: "u1", Password: "p1"}), "host")
	assert.NotEqual(t, base, specWith(&credential.Registry{Host: "reg.example", Username: "u2", Password: "p1"}), "username")
	assert.Equal(t, base, specWith(&credential.Registry{Host: "reg.example", Username: "u1", Password: "p2"}), "password")
}

func deleteRig(t *testing.T, state string, boundTo *uuid.UUID) (*Activities, *fakeSessions, *sessionExecutor, uuid.UUID) {
	t.Helper()
	exec := &sessionExecutor{mockExecutor: &mockExecutor{}}
	sessions := &fakeSessions{bySession: uuid.New()}
	sessions.getFn = func(int) *workload.SessionState {
		return &workload.SessionState{State: state, BoundNodeExecutionID: boundTo}
	}
	acts := NewWithExecutor(&mockWorkloadClient{}, exec, callback.NewHashCache())
	acts.sessions = sessions
	return acts, sessions, exec, sessions.bySession
}

func TestDeleteAgentJob_SessionNodeDeletesSessionPod(t *testing.T) {
	execID, runID := uuid.New(), uuid.New()
	acts, sessions, exec, sid := deleteRig(t, "ended", &execID)
	perExec := false
	exec.mockExecutor.cleanupFn = func(context.Context, uuid.UUID) error { perExec = true; return nil }

	require.NoError(t, acts.DeleteAgentJob(context.Background(), DeleteAgentJobParams{RunID: runID, NodeExecutionID: execID}))

	assert.Equal(t, []uuid.UUID{execID}, sessions.ended)
	assert.Equal(t, []uuid.UUID{sid}, exec.cleaned)
	assert.False(t, perExec, "a session node is not cleaned up by execution")
}

func TestDeleteAgentJob_SessionReboundByAClaimKeepsThePod(t *testing.T) {
	execID, other := uuid.New(), uuid.New()
	acts, _, exec, _ := deleteRig(t, "busy", &other)

	require.NoError(t, acts.DeleteAgentJob(context.Background(), DeleteAgentJobParams{RunID: uuid.New(), NodeExecutionID: execID}))

	assert.Empty(t, exec.cleaned)
}

func TestDeleteAgentJob_RetryAfterEndStillDeletesThePod(t *testing.T) {
	// The end already happened on a previous attempt, so it reports nothing to end; the pod must
	// still go because the session reads ended and bound to this execution.
	execID := uuid.New()
	acts, sessions, exec, sid := deleteRig(t, "ended", &execID)
	nothingToEnd := false
	sessions.endReturns = &nothingToEnd

	require.NoError(t, acts.DeleteAgentJob(context.Background(), DeleteAgentJobParams{RunID: uuid.New(), NodeExecutionID: execID}))

	assert.Equal(t, []uuid.UUID{sid}, exec.cleaned)
	assert.Equal(t, []uuid.UUID{execID}, sessions.ended)
}

func TestNewWithExecutor_SessionsNeedASessionCapableExecutor(t *testing.T) {
	sessions := &fakeSessions{}
	plain := NewWithExecutor(&sessionCapableClient{mockWorkloadClient: &mockWorkloadClient{}, fakeSessions: sessions}, &mockExecutor{}, callback.NewHashCache())
	assert.Nil(t, plain.sessions, "a plain executor cannot clean up a warm pod")

	capable := NewWithExecutor(&sessionCapableClient{mockWorkloadClient: &mockWorkloadClient{}, fakeSessions: sessions}, &sessionExecutor{mockExecutor: &mockExecutor{}}, callback.NewHashCache())
	assert.NotNil(t, capable.sessions)
}

func TestDeleteAgentJob_NodeOnNoSessionCleansUpByExecution(t *testing.T) {
	execID := uuid.New()
	acts, sessions, exec, _ := deleteRig(t, "ended", &execID)
	sessions.bySession = uuid.Nil
	var got uuid.UUID
	exec.mockExecutor.cleanupFn = func(_ context.Context, id uuid.UUID) error { got = id; return nil }

	require.NoError(t, acts.DeleteAgentJob(context.Background(), DeleteAgentJobParams{RunID: uuid.New(), NodeExecutionID: execID}))

	assert.Equal(t, execID, got)
	assert.Empty(t, exec.cleaned)
}

// A stopped node's secret stops authenticating on this Worker even while the registry can still
// return its hash, on a warm pod and on a pod of its own alike.
func TestDeleteAgentJob_TheNodesSecretStopsAuthenticating(t *testing.T) {
	for name, onSession := range map[string]bool{"session node": true, "node on no session": false} {
		t.Run(name, func(t *testing.T) {
			execID, runID := uuid.New(), uuid.New()
			acts, sessions, _, _ := deleteRig(t, "ended", &execID)
			if !onSession {
				sessions.bySession = uuid.Nil
			}
			hash := executor.HashSecret("node-secret")
			acts.hashCache.Put(execID, hash)
			verifier := callback.NewSecretVerifier(acts.hashCache, &stubResolver{hash: hash})

			require.NoError(t, acts.DeleteAgentJob(context.Background(), DeleteAgentJobParams{RunID: runID, NodeExecutionID: execID}))

			ok, err := verifier.VerifySecret(context.Background(), runID, execID, "node-secret")
			require.NoError(t, err)
			assert.False(t, ok)
		})
	}
}

type stubResolver struct{ hash string }

func (r *stubResolver) ResolveJobSecretHash(context.Context, uuid.UUID, uuid.UUID) (string, error) {
	return r.hash, nil
}

func TestFetchPodLogs_SessionNodeReadsTheSessionPod(t *testing.T) {
	execID := uuid.New()
	acts, _, exec, sid := deleteRig(t, "busy", &execID)

	logs, err := acts.FetchPodLogs(context.Background(), FetchPodLogsParams{RunID: uuid.New(), NodeExecutionID: execID})

	require.NoError(t, err)
	assert.Equal(t, "pod logs", logs)
	assert.Equal(t, []uuid.UUID{sid}, exec.logsOf)
}

// Logs are best effort: a registry that cannot say which pod a node ran on still leaves the
// execution's own workload to read.
func TestFetchPodLogs_LookupErrorFallsBackToTheExecutionsLogs(t *testing.T) {
	execID := uuid.New()
	acts, sessions, exec, _ := deleteRig(t, "busy", &execID)
	sessions.byErr = errors.New("registry down")
	var gotExec uuid.UUID
	exec.mockExecutor.getLogsFn = func(_ context.Context, id uuid.UUID, _ int) (string, error) {
		gotExec = id
		return "own logs", nil
	}

	logs, err := acts.FetchPodLogs(context.Background(), FetchPodLogsParams{RunID: uuid.New(), NodeExecutionID: execID})

	require.NoError(t, err)
	assert.Equal(t, "own logs", logs)
	assert.Equal(t, execID, gotExec)
	assert.Empty(t, exec.logsOf)
}

// A lookup that failed confirms nothing about the node: a fallback that finds no workload is not an
// answer, so the error comes back and Temporal retries instead of recording a placeholder as the logs.
func TestFetchPodLogs_LookupErrorWithoutConfirmedLogsFails(t *testing.T) {
	cases := map[string]func(context.Context, uuid.UUID, int) (string, error){
		"fallback fails":        func(context.Context, uuid.UUID, int) (string, error) { return "", errors.New("api down") },
		"fallback finds no pod": func(context.Context, uuid.UUID, int) (string, error) { return executor.NoPodFound, nil },
		"fallback finds no container": func(context.Context, uuid.UUID, int) (string, error) {
			return executor.NoContainerFound, nil
		},
	}
	for name, fallback := range cases {
		t.Run(name, func(t *testing.T) {
			execID := uuid.New()
			acts, sessions, exec, _ := deleteRig(t, "busy", &execID)
			sessions.byErr = errors.New("registry down")
			exec.mockExecutor.getLogsFn = fallback

			logs, err := acts.FetchPodLogs(context.Background(), FetchPodLogsParams{RunID: uuid.New(), NodeExecutionID: execID})

			require.Error(t, err)
			assert.Contains(t, err.Error(), "registry down")
			assert.Empty(t, logs)
		})
	}
}

// sessionCapableClient is a workload client that also reaches the warm-pod routes.
type sessionCapableClient struct {
	*mockWorkloadClient
	*fakeSessions
}
