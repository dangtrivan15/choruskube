package activity

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"

	"github.com/dangtrivan15/choruskube/worker/executor"
	"github.com/dangtrivan15/choruskube/worker/workload"
)

// IdleLimit is how long a warm pod may wait for its run's next node before it ends itself; the
// pod and the deadline the Worker registers for it must agree on it.
const IdleLimit = 5 * time.Minute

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
// these matches, because none can change after launch. Field order is the canonical form.
func launchSpec(prep *workload.PrepareResponse, runtime string) string {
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
	}{
		prep.Image, prep.EnableDocker, prep.DindImage, prep.AgentMemoryRequest, prep.DindMemoryRequest,
		prep.MemoryCeilingExempt, prep.Namespace, prep.ServiceAccount, runtime,
	}
	raw, _ := json.Marshal(canonical) // a struct of strings and bools cannot fail to marshal
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// sessionDeadline is when a pod serving a node launched now may be reclaimed: the node's own
// deadline, plus the idle wait it may then spend.
func sessionDeadline(b executor.Bounds) time.Time {
	return time.Now().Add(b.Deadline() + IdleLimit)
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
	spec := launchSpec(prep, runtime)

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
// state when the claim was given up and the caller must launch instead.
func (a *Activities) awaitHandover(ctx context.Context, runID, id, exec uuid.UUID) (*workload.SessionState, error) {
	deadline := time.Now().Add(handoverWait)
	for {
		state, err := a.sessions.GetSession(ctx, runID, id)
		if err != nil {
			// A blip must not fail the node: keep polling until the wait ends, then abandon.
			slog.Warn("read session during handover", "session_id", id, "error", err)
		} else if handedOver(state, exec) {
			return state, nil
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
		a.deletePod(ctx, id)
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
	return nil, nil
}

func handedOver(s *workload.SessionState, exec uuid.UUID) bool {
	return s.WorkAcknowledged && s.BoundNodeExecutionID != nil && *s.BoundNodeExecutionID == exec
}

// finishHandover adopts the secret the pod minted and extends the pod's lifetime to cover the node.
func (a *Activities) finishHandover(ctx context.Context, runID, id, exec uuid.UUID, bounds executor.Bounds, state *workload.SessionState) (launchedWorkload, error) {
	deadline := sessionDeadline(bounds)
	// Before the caller reports completion: the pod can call back the moment it starts the node.
	a.hashCache.Put(exec, state.WorkSecretHash)
	if err := a.sessions.MoveSessionDeadline(ctx, runID, id, deadline); err != nil {
		return launchedWorkload{}, fmt.Errorf("move session deadline: %w", err)
	}
	if se, ok := a.executor.(executor.SessionExecutor); ok {
		if err := se.ExtendDeadline(ctx, id, deadline); err != nil {
			return launchedWorkload{}, fmt.Errorf("extend session deadline: %w", err)
		}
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

	deadline := sessionDeadline(execParams.Bounds)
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

	result, err := a.executor.Execute(ctx, execParams)
	if err != nil {
		// Best effort: otherwise a busy row stays bound to this execution until its deadline.
		if _, endErr := a.sessions.EndSessionForExecution(ctx, runID, exec); endErr != nil {
			slog.Warn("end session after failed launch", "node_execution_id", exec, "error", endErr)
		}
		return launchedWorkload{}, fmt.Errorf("execute: %w", err)
	}
	if err := a.sessions.SetSessionPod(ctx, runID, id, result.PodName); err != nil {
		return launchedWorkload{}, fmt.Errorf("record session pod: %w", err)
	}
	return launchedWorkload{podName: result.PodName, jobSecretHash: result.JobSecretHash}, nil
}

// deletePod removes the pod of a session whose claim was abandoned, if the executor can.
func (a *Activities) deletePod(ctx context.Context, id uuid.UUID) {
	se, ok := a.executor.(executor.SessionExecutor)
	if !ok {
		return
	}
	if err := se.CleanupSession(ctx, id); err != nil {
		slog.Warn("delete abandoned session pod", "session_id", id, "error", err)
	}
}

// sessionOf finds the warm pod a node execution ran on. It reports none for a run the caller did
// not name, an executor that cannot run sessions, or an execution on no session.
func (a *Activities) sessionOf(ctx context.Context, runID, exec uuid.UUID) (uuid.UUID, bool, error) {
	if a.sessions == nil || runID == uuid.Nil {
		return uuid.Nil, false, nil
	}
	if _, ok := a.executor.(executor.SessionExecutor); !ok {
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
	if err := a.executor.(executor.SessionExecutor).CleanupSession(ctx, id); err != nil {
		return fmt.Errorf("delete session pod: %w", err)
	}
	return nil
}
