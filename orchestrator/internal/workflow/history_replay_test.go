package workflow

import (
	"io"
	"log/slog"
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	enumspb "go.temporal.io/api/enums/v1"
	historypb "go.temporal.io/api/history/v1"
	"go.temporal.io/sdk/client"
	"go.temporal.io/sdk/log"
	"go.temporal.io/sdk/worker"
	"go.temporal.io/sdk/workflow"
)

// preUpdateHumanGateHistory was recorded by TestRecordWorkflowHistory on the code before gate
// decisions could arrive as a Workflow Update. Re-recording it on later code would stop it proving
// that a run started before that change still replays.
const preUpdateHumanGateHistory = "testdata/human_gate_pre_update_history.json"

func loadHistory(t *testing.T, path string) *historypb.History {
	t.Helper()
	f, err := os.Open(path)
	require.NoError(t, err)
	defer f.Close()
	h, err := client.HistoryFromJSON(f, client.HistoryJSONOptions{})
	require.NoError(t, err)
	return h
}

// A run that opened a gate before the Update path existed keeps replaying on today's code, which
// must take the signal path for it at every version marker it finds absent.
func TestHumanGateWorkflowReplaysPreUpdateHistory(t *testing.T) {
	h := loadHistory(t, preUpdateHumanGateHistory)
	requireSignalDecidedGateBeforeTheUpdatePath(t, h)

	replayer := worker.NewWorkflowReplayer()
	replayer.RegisterWorkflow(DAGExecutorWorkflow)
	err := replayer.ReplayWorkflowHistoryWithOptions(log.NewStructuredLogger(slog.New(slog.NewTextHandler(io.Discard, nil))), h, worker.ReplayWorkflowHistoryOptions{
		OriginalExecution: workflow.Execution{ID: dagTestWorkflowIDPrefix + recordedRunID.String()},
	})
	require.NoError(t, err)
}

// requireSignalDecidedGateBeforeTheUpdatePath pins what the fixture must be for the replay to mean
// anything: a gate decided by its signal, with no Update and none of the Update path's markers.
func requireSignalDecidedGateBeforeTheUpdatePath(t *testing.T, h *historypb.History) {
	t.Helper()
	newMarkers := map[string]bool{
		humanDecisionUpdateChange:          true,
		gateOpenRequestsUpdateIntakeChange: true,
		heldClaimFailsNodeChange:           true,
		lateApprovalReopensGateChange:      true,
	}
	var signals []string
	completed := false
	for _, e := range h.GetEvents() {
		switch e.GetEventType() {
		case enumspb.EVENT_TYPE_WORKFLOW_EXECUTION_SIGNALED:
			signals = append(signals, e.GetWorkflowExecutionSignaledEventAttributes().GetSignalName())
		case enumspb.EVENT_TYPE_WORKFLOW_EXECUTION_UPDATE_ADMITTED,
			enumspb.EVENT_TYPE_WORKFLOW_EXECUTION_UPDATE_ACCEPTED,
			enumspb.EVENT_TYPE_WORKFLOW_EXECUTION_UPDATE_COMPLETED,
			enumspb.EVENT_TYPE_WORKFLOW_EXECUTION_UPDATE_REJECTED:
			t.Fatalf("fixture carries an Update event %v", e.GetEventType())
		case enumspb.EVENT_TYPE_MARKER_RECORDED:
			id := e.GetMarkerRecordedEventAttributes().GetDetails()["change-id"]
			require.NotNil(t, id, "a marker other than a version marker")
			for _, p := range id.GetPayloads() {
				for name := range newMarkers {
					assert.NotEqual(t, `"`+name+`"`, string(p.GetData()), "fixture carries the %s marker", name)
				}
			}
		case enumspb.EVENT_TYPE_ACTIVITY_TASK_SCHEDULED:
			assert.NotEqual(t, "OpenHumanGate",
				e.GetActivityTaskScheduledEventAttributes().GetActivityType().GetName(), "fixture asks for update intake")
		case enumspb.EVENT_TYPE_WORKFLOW_EXECUTION_COMPLETED:
			completed = true
		}
	}
	require.Len(t, signals, 1)
	assert.Regexp(t, "^"+SignalHumanDecisionPrefix, signals[0])
	assert.True(t, completed, "fixture should replay a whole run")
}
