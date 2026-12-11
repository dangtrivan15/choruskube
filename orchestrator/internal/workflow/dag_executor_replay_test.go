package workflow

import (
	"testing"

	"github.com/stretchr/testify/require"
	"go.temporal.io/sdk/worker"
)

// TestReplayOfADiamondRecordedBeforeActivateTargetOnce replays a run that a Temporal server
// recorded with the orchestrator as it was before the activate-target-once marker. Its join was
// created a second time, the refusal was ignored, and the join ran under a nil execution id,
// failed, and parked the run in awaiting_retry. Runs like it may still be open, so any change to
// that path not taken behind a version marker fails here; OnGetVersion mocks cannot see that.
func TestReplayOfADiamondRecordedBeforeActivateTargetOnce(t *testing.T) {
	replayer := worker.NewWorkflowReplayer()
	replayer.RegisterWorkflow(DAGExecutorWorkflow)
	require.NoError(t, replayer.ReplayWorkflowHistoryFromJSONFile(nil, "testdata/diamond-before-activate-target-once.json"))
}
