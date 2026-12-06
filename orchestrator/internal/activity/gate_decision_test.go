package activity

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.temporal.io/sdk/temporal"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/apiclient"
)

func TestOpenGateForDecision_SendsDecisionIntakeAndParsesTheMarkerBack(t *testing.T) {
	var f gateFixture
	f = newGateFixture(t, func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, http.MethodPut, r.Method)
		assert.Equal(t, fmt.Sprintf("/internal/runs/%s/node-executions/%s/status", f.runID, f.execID), r.URL.Path)
		body := map[string]any{}
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		assert.Equal(t, "update", body["decisionIntake"])
		assert.Equal(t, "awaiting_human", body["status"])
		w.Write([]byte(`{"decisionIntake":"update"}`))
	})

	got, err := f.acts.OpenGateForDecision(withWorkflowRunID(t, f.runID), UpdateNodeExecStatusParams{
		RunID: f.runID, NodeExecutionID: f.execID, Status: "awaiting_human",
	})
	require.NoError(t, err)
	assert.Equal(t, OpenedGate{DecisionIntake: "update"}, got)
}

func TestOpenGateForDecision_NoMarkerInTheResponseIsEmptyNotAnError(t *testing.T) {
	f := newGateFixture(t, func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{}`))
	})

	got, err := f.acts.OpenGateForDecision(withWorkflowRunID(t, f.runID), UpdateNodeExecStatusParams{
		RunID: f.runID, NodeExecutionID: f.execID, Status: "awaiting_human",
	})
	require.NoError(t, err)
	assert.Equal(t, OpenedGate{DecisionIntake: ""}, got)
}

func TestOpenGateForDecision_RejectsAForeignRun(t *testing.T) {
	acts := NewActivities(apiclient.NewClient("http://unused.invalid"), nil, nil)

	_, err := acts.OpenGateForDecision(withWorkflowRunID(t, uuid.New()), UpdateNodeExecStatusParams{
		RunID: uuid.New(), NodeExecutionID: uuid.New(), Status: "awaiting_human",
	})
	require.Error(t, err)
	assert.Contains(t, err.Error(), "but was scheduled by run")
}

func TestClaimGateDecision_PostsToTheClaimRouteAndReturnsTheAnswer(t *testing.T) {
	approvalID := "s1"
	var f gateFixture
	f = newGateFixture(t, func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, http.MethodPost, r.Method)
		assert.Equal(t, fmt.Sprintf("/internal/runs/%s/node-executions/%s/gate-decision/claim", f.runID, f.execID), r.URL.Path)
		var body apiclient.GateClaimRequest
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		assert.Equal(t, "approved", body.Decision)
		fmt.Fprintf(w, `{"approvalId":"%s"}`, approvalID)
	})

	decisionID := uuid.New()
	got, err := f.acts.ClaimGateDecision(withWorkflowRunID(t, f.runID), ClaimGateDecisionParams{
		RunID: f.runID, NodeExecutionID: f.execID,
		Request: apiclient.GateClaimRequest{Decision: "approved", DecisionID: decisionID},
	})
	require.NoError(t, err)
	require.NotNil(t, got.ApprovalID)
	assert.Equal(t, approvalID, *got.ApprovalID)
}

func TestClaimGateDecision_409IsNonRetryable(t *testing.T) {
	f := newGateFixture(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusConflict)
		w.Write([]byte("gate already decided"))
	})

	_, err := f.acts.ClaimGateDecision(withWorkflowRunID(t, f.runID), ClaimGateDecisionParams{
		RunID: f.runID, NodeExecutionID: f.execID,
		Request: apiclient.GateClaimRequest{Decision: "approved"},
	})
	appErr, ok := err.(*temporal.ApplicationError)
	require.Truef(t, ok, "want the *ApplicationError itself, got %T: %v", err, err)
	assert.True(t, appErr.NonRetryable())
	assert.Equal(t, apiclient.GateDecisionRejectedType, appErr.Type())
}

func TestClaimGateDecision_RejectsAForeignRun(t *testing.T) {
	acts := NewActivities(apiclient.NewClient("http://unused.invalid"), nil, nil)

	_, err := acts.ClaimGateDecision(withWorkflowRunID(t, uuid.New()), ClaimGateDecisionParams{
		RunID: uuid.New(), NodeExecutionID: uuid.New(),
	})
	require.Error(t, err)
	assert.Contains(t, err.Error(), "but was scheduled by run")
}
