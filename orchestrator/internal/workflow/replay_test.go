package workflow

import (
	"testing"

	"go.temporal.io/sdk/worker"
)

// TestReplayRecordedHistories replays two real Temporal histories recorded against the
// orchestrator's workflow code as it stood before Workflow Updates replaced the human-decision
// signal: a gate decided by rejection, and a gate decided by approval that finalizes
// asynchronously (finalizing -> plan -> complete). A later change to the gate-decision mechanism
// must keep replaying these pre-Update histories, or it has broken an already-running gate.
func TestReplayRecordedHistories(t *testing.T) {
	replayer := worker.NewWorkflowReplayer()
	replayer.RegisterWorkflow(DAGExecutorWorkflow)

	for _, f := range []string{
		"testdata/gate_signal_reject.json",
		"testdata/gate_signal_approve_finalize.json",
	} {
		if err := replayer.ReplayWorkflowHistoryFromJSONFile(nil, f); err != nil {
			t.Fatalf("replay %s: %v", f, err)
		}
	}
}
