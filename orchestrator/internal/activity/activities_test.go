package activity

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.temporal.io/sdk/temporal"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/apiclient"
	"github.com/dangtrivan15/choruskube/orchestrator/internal/prompt"
	"github.com/dangtrivan15/choruskube/orchestrator/internal/state"
)

func TestCreateNodeExecution(t *testing.T) {
	execID := uuid.New()
	templateNodeID := uuid.New()
	runID := uuid.New()

	apiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusCreated)
		json.NewEncoder(w).Encode(map[string]interface{}{
			"id":             execID,
			"templateNodeId": templateNodeID,
			"status":         "pending",
			"iteration":      1,
			"graphVersion":   1,
			"artifactRefs":   "{}",
		})
	}))
	defer apiServer.Close()

	client := apiclient.NewClient(apiServer.URL)
	activities := NewActivities(client, prompt.NewResolver(), nil)

	result, err := activities.CreateNodeExecution(withWorkflowRunID(t, runID), CreateNodeExecParams{
		WorkflowRunID:  runID,
		TemplateNodeID: templateNodeID,
		GraphVersion:   1,
	})
	require.NoError(t, err)
	assert.Equal(t, execID, result)
}

func TestCreateNodeExecution_429_ReturnsNonRetryableError(t *testing.T) {
	runID := uuid.New()
	templateNodeID := uuid.New()

	apiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
		w.Write([]byte(`{"error":"quota_exceeded","quotaType":"monthly_node_executions","current":5000,"limit":5000}`))
	}))
	defer apiServer.Close()

	client := apiclient.NewClient(apiServer.URL)
	activities := NewActivities(client, prompt.NewResolver(), nil)

	_, err := activities.CreateNodeExecution(withWorkflowRunID(t, runID), CreateNodeExecParams{
		WorkflowRunID:  runID,
		TemplateNodeID: templateNodeID,
		GraphVersion:   1,
	})
	require.Error(t, err)

	var appErr *temporal.ApplicationError
	require.True(t, errors.As(err, &appErr))
	assert.True(t, appErr.NonRetryable())
	assert.Equal(t, "QUOTA_EXCEEDED", appErr.Type())
	assert.Contains(t, appErr.Error(), "quota exceeded")
}

func TestCreateNodeExecution_500_ReturnsRetryableError(t *testing.T) {
	runID := uuid.New()
	templateNodeID := uuid.New()

	apiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		w.Write([]byte("internal error"))
	}))
	defer apiServer.Close()

	client := apiclient.NewClient(apiServer.URL)
	activities := NewActivities(client, prompt.NewResolver(), nil)

	_, err := activities.CreateNodeExecution(withWorkflowRunID(t, runID), CreateNodeExecParams{
		WorkflowRunID:  runID,
		TemplateNodeID: templateNodeID,
		GraphVersion:   1,
	})
	require.Error(t, err)

	var appErr *temporal.ApplicationError
	assert.False(t, errors.As(err, &appErr), "500 errors should not be wrapped as ApplicationError")
}

func TestWriteExecutionLog(t *testing.T) {
	var gotID string
	apiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, http.MethodPost, r.Method)
		assert.Contains(t, r.URL.Path, "/logs")
		var body map[string]string
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		gotID = body["id"]
		w.WriteHeader(http.StatusCreated)
	}))
	defer apiServer.Close()

	client := apiclient.NewClient(apiServer.URL)
	acts := NewActivities(client, nil, nil)

	runID := uuid.New()
	err := acts.WriteExecutionLog(withWorkflowRunID(t, runID), WriteExecutionLogParams{
		RunID: runID, NodeExecutionID: uuid.New(), Level: "info", Message: "test log",
	})
	require.NoError(t, err)
	assert.NotEmpty(t, gotID)
}

// TestWriteExecutionLog_RepeatSendsTheSameID proves the id WriteExecutionLog sends is a pure
// function of the activity's own identity (workflow id, workflow execution run id, activity id):
// stable across a Temporal retry of one scheduled activity, and distinct from any other activity
// or run so the API's insert-if-absent never conflates two different log lines.
func TestWriteExecutionLog_RepeatSendsTheSameID(t *testing.T) {
	var gotIDs []string
	apiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		gotIDs = append(gotIDs, body["id"])
		w.WriteHeader(http.StatusCreated)
	}))
	defer apiServer.Close()

	acts := NewActivities(apiclient.NewClient(apiServer.URL), nil, nil)
	runID := uuid.New()
	params := WriteExecutionLogParams{RunID: runID, NodeExecutionID: uuid.New(), Level: "info", Message: "retry me"}

	// Same activity info sent twice (a retry of the same scheduled attempt): same id.
	require.NoError(t, acts.WriteExecutionLog(withActivityIdentity(t, runID, "wf-run-1", "act-1"), params))
	require.NoError(t, acts.WriteExecutionLog(withActivityIdentity(t, runID, "wf-run-1", "act-1"), params))
	require.Len(t, gotIDs, 2)
	assert.Equal(t, gotIDs[0], gotIDs[1])

	// A different activity id (a different scheduled step): a different log id.
	require.NoError(t, acts.WriteExecutionLog(withActivityIdentity(t, runID, "wf-run-1", "act-2"), params))
	assert.NotEqual(t, gotIDs[0], gotIDs[2])

	// A different workflow execution run id (a different run of the same workflow id, e.g. a
	// Continue-As-New): also a different log id.
	require.NoError(t, acts.WriteExecutionLog(withActivityIdentity(t, runID, "wf-run-2", "act-1"), params))
	assert.NotEqual(t, gotIDs[0], gotIDs[3])
}

func TestUpdateNodeExecutionStatus(t *testing.T) {
	apiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, http.MethodPut, r.Method)
		w.WriteHeader(http.StatusOK)
		json.NewEncoder(w).Encode(map[string]interface{}{"id": uuid.New().String(), "status": "failed"})
	}))
	defer apiServer.Close()

	client := apiclient.NewClient(apiServer.URL)
	acts := NewActivities(client, nil, nil)

	errMsg := "heartbeat timeout"
	runID := uuid.New()
	err := acts.UpdateNodeExecutionStatus(withWorkflowRunID(t, runID), UpdateNodeExecStatusParams{
		RunID: runID, NodeExecutionID: uuid.New(), Status: "failed", ErrorMessage: &errMsg,
	})
	require.NoError(t, err)
}

func TestUpdateWorkflowRunStatus(t *testing.T) {
	apiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, http.MethodPut, r.Method)
		w.WriteHeader(http.StatusOK)
	}))
	defer apiServer.Close()

	client := apiclient.NewClient(apiServer.URL)
	acts := NewActivities(client, nil, nil)

	runID := uuid.New()
	err := acts.UpdateWorkflowRunStatus(withWorkflowRunID(t, runID), UpdateRunStatusParams{
		RunID: runID, Status: "awaiting_retry",
	})
	require.NoError(t, err)
}

func TestSetNodeDecision(t *testing.T) {
	var receivedBody map[string]string
	apiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, http.MethodPut, r.Method)
		assert.Contains(t, r.URL.Path, "/decision")
		json.NewDecoder(r.Body).Decode(&receivedBody)
		w.WriteHeader(http.StatusOK)
		json.NewEncoder(w).Encode(map[string]string{"decision": receivedBody["decision"]})
	}))
	defer apiServer.Close()

	client := apiclient.NewClient(apiServer.URL)
	acts := NewActivities(client, nil, nil)

	runID := uuid.New()
	err := acts.SetNodeDecision(withWorkflowRunID(t, runID), SetNodeDecisionParams{
		RunID: runID, NodeExecutionID: uuid.New(), Decision: "approved",
	})
	require.NoError(t, err)
	assert.Equal(t, "approved", receivedBody["decision"])
}

func TestUpdateNodeExecutionStatus_WithArtifactRefs(t *testing.T) {
	var receivedBody map[string]interface{}

	apiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, http.MethodPut, r.Method)
		json.NewDecoder(r.Body).Decode(&receivedBody)
		w.WriteHeader(http.StatusOK)
		json.NewEncoder(w).Encode(map[string]interface{}{"id": uuid.New().String(), "status": "completed"})
	}))
	defer apiServer.Close()

	client := apiclient.NewClient(apiServer.URL)
	acts := NewActivities(client, nil, nil)

	refs := `{"report.pdf":"orgs/myorg/runs/abc/out/report.pdf"}`
	result := "done"
	runID := uuid.New()
	err := acts.UpdateNodeExecutionStatus(withWorkflowRunID(t, runID), UpdateNodeExecStatusParams{
		RunID:           runID,
		NodeExecutionID: uuid.New(),
		Status:          "completed",
		Result:          &result,
		ArtifactRefs:    &refs,
	})
	require.NoError(t, err)
	assert.Equal(t, refs, receivedBody["artifactRefs"], "artifactRefs should be forwarded to PUT body")
}

func TestLoadReviewHistoryJSON_PreservesFeedbackText(t *testing.T) {
	runID := uuid.New()
	combinedFeedback := "## Chat Transcript\nReviewer: what about CSV import?\n\n## Reviewer Feedback\nPlease avoid duplicating the CSV import epic"

	apiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Contains(t, r.URL.Path, "/review-history")
		w.WriteHeader(http.StatusOK)
		fmt.Fprintf(w, `[
			{
				"id": "%s",
				"loopGroup": "proposal-review",
				"iteration": 1,
				"reviewerType": "human",
				"decision": "rejected",
				"result": %q,
				"status": "completed",
				"artifactRefs": "{}",
				"nodeLabel": "roadmap_human_gate",
				"timestamp": "2026-01-01T00:00:00Z"
			},
			{
				"id": "%s",
				"loopGroup": "proposal-review",
				"iteration": 2,
				"reviewerType": "human",
				"decision": "approved",
				"result": "",
				"status": "completed",
				"artifactRefs": "{}",
				"nodeLabel": "roadmap_human_gate",
				"timestamp": "2026-01-01T00:10:00Z"
			}
		]`, uuid.New().String(), combinedFeedback, uuid.New().String())
	}))
	defer apiServer.Close()

	client := apiclient.NewClient(apiServer.URL)
	acts := NewActivities(client, nil, nil)

	jsonStr, err := acts.LoadReviewHistoryJSON(withWorkflowRunID(t, runID), LoadReviewHistoryJSONParams{
		RunID:     runID,
		LoopGroup: "proposal-review",
	})
	require.NoError(t, err)

	assert.Contains(t, jsonStr, "## Chat Transcript")
	assert.Contains(t, jsonStr, "## Reviewer Feedback")
	assert.Contains(t, jsonStr, "Please avoid duplicating the CSV import epic")

	var decoded []map[string]interface{}
	require.NoError(t, json.Unmarshal([]byte(jsonStr), &decoded))
	require.Len(t, decoded, 2)
	assert.Equal(t, "", decoded[1]["Result"])
	assert.NotContains(t, jsonStr, `"Result":null`)
}

func TestReportEdgeStatesRefusesAnotherRun(t *testing.T) {
	var hits atomic.Int32
	apiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer apiServer.Close()
	acts := NewActivities(apiclient.NewClient(apiServer.URL), prompt.NewResolver(), nil)

	err := acts.ReportEdgeStates(withWorkflowRunID(t, uuid.New()), ReportEdgeStatesParams{
		RunID: uuid.New(),
		Edges: []state.EdgeStateEntry{{TemplateEdgeID: uuid.New(), State: "arrived"}},
	})
	require.Error(t, err)
	assert.Contains(t, err.Error(), "but was scheduled by run")
	assert.Zero(t, hits.Load(), "a run's workflow must not report another run's edge states")
}
