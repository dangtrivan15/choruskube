package activity

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"strconv"
	"time"

	"github.com/google/uuid"
	"go.temporal.io/sdk/temporal"

	"github.com/dangtrivan15/choruskube/worker/executor"
	"github.com/dangtrivan15/choruskube/worker/workload"
)

// DefaultIdleLimit is how long a warm pod waits for its run's next node before it ends itself,
// unless the Worker sets IdleLimitEnv.
const DefaultIdleLimit = 5 * time.Minute

// IdleLimitEnv is the Worker environment variable that sets the idle limit.
const IdleLimitEnv = "SESSION_IDLE_LIMIT"

// The session loop reads this name once at start; under any other a pod keeps its own 300 s default,
// out of step with the deadline the Worker registers.
const idleSecondsEnv = "CHORUSKUBE_SESSION_IDLE_SECONDS"

// ParseIdleLimit parses raw (typically os.Getenv(IdleLimitEnv)) as a Go duration; "" is
// DefaultIdleLimit. The pod counts whole seconds, so anything but a positive whole number of seconds
// is an error, and the Worker fails at startup rather than run pods on a limit it did not mean.
func ParseIdleLimit(raw string) (time.Duration, error) {
	if raw == "" {
		return DefaultIdleLimit, nil
	}
	d, err := time.ParseDuration(raw)
	if err != nil {
		return 0, fmt.Errorf("parse %s %q: %w", IdleLimitEnv, raw, err)
	}
	if d < time.Second || d%time.Second != 0 {
		return 0, fmt.Errorf("%s must be a positive whole number of seconds, got %q", IdleLimitEnv, raw)
	}
	return d, nil
}

// HandoverWait is how long a claimed pod has to acknowledge its work before the Worker gives up
// on it and launches a new pod.
const HandoverWait = 60 * time.Second

// Vars so a test can shorten the wait; production never changes them.
var (
	handoverWait = HandoverWait
	handoverPoll = 500 * time.Millisecond
)

// sessionClient is the part of *workload.Client that claims, creates and records warm pods.
type sessionClient interface {
	CreateSession(ctx context.Context, runID uuid.UUID, p workload.CreateSessionParams) (uuid.UUID, error)
	ClaimSession(ctx context.Context, runID uuid.UUID, launchSpec string, nodeExecID uuid.UUID, work workload.SessionWork) (uuid.UUID, bool, error)
	GetSession(ctx context.Context, runID, id uuid.UUID) (*workload.SessionState, error)
	AbandonSession(ctx context.Context, runID, id, nodeExecID uuid.UUID) (bool, error)
	SetSessionPod(ctx context.Context, runID, id uuid.UUID, podName string) error
	MoveSessionDeadline(ctx context.Context, runID, id uuid.UUID, deadline time.Time) error
	EndSessionForExecution(ctx context.Context, runID, nodeExecID uuid.UUID) (bool, error)
	SessionByExecution(ctx context.Context, runID, nodeExecID uuid.UUID) (uuid.UUID, bool, error)
}

var _ sessionClient = (*workload.Client)(nil)

// launchSpec identifies what a pod was launched with: a pod may serve a node only if every one of
// these matches, because none can change after launch. Field order is the canonical form. The
// registry password stays out: the spec is stored, and a hash of a weak password can be brute-forced.
func launchSpec(prep *workload.PrepareResponse, runtime string, registry *executor.RegistryCredentials) string {
	var registryHost, registryUser string
	if registry != nil {
		registryHost, registryUser = registry.Host, registry.Username
	}
	canonical := struct {
		Image               string `json:"image"`
		EnableDocker        bool   `json:"enableDocker"`
		DindImage           string `json:"dindImage"`
		AgentMemoryRequest  string `json:"agentMemoryRequest"`
		DindMemoryRequest   string `json:"dindMemoryRequest"`
		MemoryCeilingExempt bool   `json:"memoryCeilingExempt"`
		Namespace           string `json:"namespace"`
		ServiceAccount      string `json:"serviceAccount"`
		Runtime             string `json:"runtime"`
		RegistryLogin       bool   `json:"registryLogin"`
		RegistryHost        string `json:"registryHost"`
		RegistryUser        string `json:"registryUser"`
	}{
		prep.Image, prep.EnableDocker, prep.DindImage, prep.AgentMemoryRequest, prep.DindMemoryRequest,
		prep.MemoryCeilingExempt, prep.Namespace, prep.ServiceAccount, runtime,
		registry != nil, registryHost, registryUser,
	}
	raw, _ := json.Marshal(canonical) // a struct of strings and bools cannot fail to marshal
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// SetIdleLimit sets how long a warm pod waits for its run's next node before it ends itself. Call it
// before registering the Activities. It keeps whole seconds and ignores less than one: the pod counts
// whole seconds, and the deadline the Worker registers must agree with it.
func (a *Activities) SetIdleLimit(d time.Duration) {
	if d < time.Second {
		return
	}
	a.idleLimit = d.Truncate(time.Second)
}

// sessionDeadline is when a pod serving a node launched now may be reclaimed: the node's own
// deadline, plus the idle wait it may then spend.
func (a *Activities) sessionDeadline(b executor.Bounds) time.Time {
	return time.Now().Add(b.Deadline() + a.idleLimit)
}

// launchedWorkload is what a finished launch or handover reports to the API server.
type launchedWorkload struct {
	podName       string
	jobSecretHash string
}

// runOnSession places one agent node on a warm pod: claim an idle one and hand the work over, or
// launch a new pod that will serve this node and the run's later ones.
func (a *Activities) runOnSession(ctx context.Context, runID uuid.UUID, prep *workload.PrepareResponse, runtime string, env map[string]string, configJSON map[string]interface{}, execParams executor.ExecutionParams) (launchedWorkload, error) {
	exec := execParams.NodeExecutionID
	spec := launchSpec(prep, runtime, execParams.Credentials.Registry)

	workEnv := make(map[string]string, len(env))
	for k, v := range env {
		workEnv[k] = v
	}
	delete(workEnv, "JOB_SECRET") // the node secret must never enter the registry
	id, claimed, err := a.sessions.ClaimSession(ctx, runID, spec, exec, workload.SessionWork{Config: configJSON, Env: workEnv})
	if err != nil {
		return launchedWorkload{}, fmt.Errorf("claim session: %w", err)
	}
	if claimed {
		state, err := a.awaitHandover(ctx, runID, id, exec)
		if err != nil {
			return launchedWorkload{}, err
		}
		if state != nil {
			return a.finishHandover(ctx, runID, id, exec, execParams.Bounds, state)
		}
	}
	return a.launchSession(ctx, runID, spec, execParams)
}

// awaitHandover waits for the claimed pod to acknowledge this execution's work. It returns nil
// state when the claim was given up and the caller must launch instead, and an error when the node
// was stopped meanwhile.
func (a *Activities) awaitHandover(ctx context.Context, runID, id, exec uuid.UUID) (*workload.SessionState, error) {
	deadline := time.Now().Add(handoverWait)
	for {
		// The heartbeat keeps the activity alive and delivers a Temporal cancel. A pause or cancel
		// stops this wait through the registry read below, which sees the session ended.
		recordHeartbeat(ctx)
		state, err := a.sessions.GetSession(ctx, runID, id)
		if err != nil {
			// A blip must not fail the node: keep polling until the wait ends, then abandon.
			slog.Warn("read session during handover", "session_id", id, "error", err)
		} else if handedOver(state, exec) {
			return state, nil
		} else if stoppedDuringHandover(state, exec) {
			return nil, errStoppedDuringHandover(exec)
		}
		if !time.Now().Before(deadline) {
			break
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(handoverPoll):
		}
	}

	abandoned, err := a.sessions.AbandonSession(ctx, runID, id, exec)
	if err != nil {
		return nil, fmt.Errorf("abandon session: %w", err)
	}
	if abandoned {
		a.deletePod(ctx, runID, exec, id)
		return nil, nil
	}
	// The pod may have acknowledged between the last poll and the abandon: only then is the
	// session still ours.
	state, err := a.sessions.GetSession(ctx, runID, id)
	if err != nil {
		return nil, fmt.Errorf("read session: %w", err)
	}
	if handedOver(state, exec) {
		return state, nil
	}
	if stoppedDuringHandover(state, exec) {
		return nil, errStoppedDuringHandover(exec)
	}
	return nil, nil
}

func handedOver(s *workload.SessionState, exec uuid.UUID) bool {
	return s.WorkAcknowledged && s.BoundNodeExecutionID != nil && *s.BoundNodeExecutionID == exec
}

// stoppedDuringHandover is true only after DeleteAgentJob for exec, which ended the session and
// deleted its pod: the pod's own end refuses a session bound and unacknowledged, and a claim
// cannot rebind a busy one. Launching then would start a pod for a node that was paused or cancelled.
func stoppedDuringHandover(s *workload.SessionState, exec uuid.UUID) bool {
	return s.State == "ended" && !s.WorkAcknowledged && s.BoundNodeExecutionID != nil && *s.BoundNodeExecutionID == exec
}

func errStoppedDuringHandover(exec uuid.UUID) error {
	return temporal.NewNonRetryableApplicationError(
		fmt.Sprintf("node execution %s was stopped while it was being handed to a warm pod", exec),
		"SessionEndedDuringHandover", nil)
}

// finishHandover adopts the secret the pod minted and extends the pod's lifetime to cover the node.
func (a *Activities) finishHandover(ctx context.Context, runID, id, exec uuid.UUID, bounds executor.Bounds, state *workload.SessionState) (launchedWorkload, error) {
	deadline := a.sessionDeadline(bounds)
	// Before the caller reports completion: the pod can call back the moment it starts the node.
	a.hashCache.Put(exec, state.WorkSecretHash)
	if err := a.sessions.MoveSessionDeadline(ctx, runID, id, deadline); err != nil {
		return launchedWorkload{}, fmt.Errorf("move session deadline: %w", err)
	}
	if err := a.executor.(executor.SessionExecutor).ExtendDeadline(ctx, runID, exec, id, deadline); err != nil {
		return launchedWorkload{}, fmt.Errorf("extend session deadline: %w", err)
	}
	slog.Info("node handed to a warm pod", "node_execution_id", exec, "session_id", id)
	return launchedWorkload{podName: state.PodName, jobSecretHash: state.WorkSecretHash}, nil
}

// launchSession starts a new pod that serves this node first, then registers it as busy.
func (a *Activities) launchSession(ctx context.Context, runID uuid.UUID, spec string, execParams executor.ExecutionParams) (launchedWorkload, error) {
	exec := execParams.NodeExecutionID
	tokenBytes := make([]byte, 32)
	if _, err := rand.Read(tokenBytes); err != nil {
		return launchedWorkload{}, fmt.Errorf("generate session token: %w", err)
	}
	token := hex.EncodeToString(tokenBytes)

	deadline := a.sessionDeadline(execParams.Bounds)
	id, err := a.sessions.CreateSession(ctx, runID, workload.CreateSessionParams{
		LaunchSpec:           spec,
		TokenHash:            executor.HashSecret(token),
		FirstNodeExecutionID: exec,
		DeadlineAt:           deadline,
	})
	if err != nil {
		return launchedWorkload{}, fmt.Errorf("create session: %w", err)
	}
	execParams.Session = &executor.SessionLaunch{ID: id, Token: token, Deadline: deadline}
	podEnv := make(map[string]string, len(execParams.Environment)+1)
	for k, v := range execParams.Environment {
		podEnv[k] = v
	}
	podEnv[idleSecondsEnv] = strconv.FormatInt(int64(a.idleLimit/time.Second), 10)
	execParams.Environment = podEnv

	result, err := a.executor.Execute(ctx, execParams)
	if err != nil {
		// Best effort: otherwise a busy row stays bound to this execution until its deadline.
		if _, endErr := a.sessions.EndSessionForExecution(ctx, runID, exec); endErr != nil {
			slog.Warn("end session after failed launch", "node_execution_id", exec, "error", endErr)
		}
		return launchedWorkload{}, fmt.Errorf("execute: %w", err)
	}
	// Before any network call: the pod can call back the moment it starts.
	a.hashCache.Put(exec, result.JobSecretHash)
	if err := a.sessions.SetSessionPod(ctx, runID, id, result.PodName); err != nil {
		return launchedWorkload{}, fmt.Errorf("record session pod: %w", err)
	}
	return launchedWorkload{podName: result.PodName, jobSecretHash: result.JobSecretHash}, nil
}

// deletePod removes the pod of a session whose claim was abandoned.
func (a *Activities) deletePod(ctx context.Context, runID, exec, id uuid.UUID) {
	if err := a.executor.(executor.SessionExecutor).CleanupSession(ctx, runID, exec, id); err != nil {
		slog.Warn("delete abandoned session pod", "session_id", id, "error", err)
	}
}

// sessionOf finds the warm pod a node execution ran on. It reports none for a run the caller did
// not name, a Worker that runs no sessions, or an execution on no session.
func (a *Activities) sessionOf(ctx context.Context, runID, exec uuid.UUID) (uuid.UUID, bool, error) {
	if a.sessions == nil || runID == uuid.Nil {
		return uuid.Nil, false, nil
	}
	id, found, err := a.sessions.SessionByExecution(ctx, runID, exec)
	if err != nil {
		return uuid.Nil, false, fmt.Errorf("find session of execution: %w", err)
	}
	return id, found, nil
}

// deleteSessionPod ends the session bound to exec and deletes its pod, but only if the session
// is then ended and still bound to exec: the end may have lost to a claim that rebound the pod to
// a later node. It re-reads the state rather than trusting the end's own result, so a retry after a
// failed delete still deletes the pod.
func (a *Activities) deleteSessionPod(ctx context.Context, runID, exec, id uuid.UUID) error {
	if _, err := a.sessions.EndSessionForExecution(ctx, runID, exec); err != nil {
		return fmt.Errorf("end session: %w", err)
	}
	state, err := a.sessions.GetSession(ctx, runID, id)
	if err != nil {
		return fmt.Errorf("read session: %w", err)
	}
	if state.State != "ended" || state.BoundNodeExecutionID == nil || *state.BoundNodeExecutionID != exec {
		return nil
	}
	if err := a.executor.(executor.SessionExecutor).CleanupSession(ctx, runID, exec, id); err != nil {
		return fmt.Errorf("delete session pod: %w", err)
	}
	return nil
}
