package activity

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.temporal.io/sdk/temporal"
)

func TestOpenHumanGate_AsksForIntakeAndReturnsTheAnswer(t *testing.T) {
	var f gateFixture
	f = newGateFixture(t, func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, fmt.Sprintf("/internal/runs/%s/node-executions/%s/status", f.runID, f.execID), r.URL.Path)
		raw, _ := io.ReadAll(r.Body)
		assert.JSONEq(t, `{"status":"awaiting_human","finalizeMode":"async","requestsUpdateIntake":true}`, string(raw))
		w.Write([]byte(`{"status":"awaiting_human","decisionIntakeConfirmed":true}`))
	})
	mode := "async"
	got, err := f.acts.OpenHumanGate(withWorkflowRunID(t, f.runID), OpenHumanGateParams{
		RunID: f.runID, NodeExecutionID: f.execID, FinalizeMode: &mode, RequestsUpdateIntake: true,
	})
	require.NoError(t, err)
	assert.Equal(t, OpenHumanGateResult{DecisionIntakeConfirmed: true}, got)
}

func TestClaimGateDecision_MapsTheClaim(t *testing.T) {
	approval := uuid.New()
	var f gateFixture
	f = newGateFixture(t, func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, fmt.Sprintf("/internal/runs/%s/node-executions/%s/claim-decision", f.runID, f.execID), r.URL.Path)
		var body map[string]any
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		assert.Equal(t, "u-1", body["claimId"])
		fmt.Fprintf(w, `{"claimId":"u-1","outcome":"finalizing","decision":"approved","result":"ok","attachmentRefs":"{}","approvalId":"%s"}`, approval)
	})
	got, err := f.acts.ClaimGateDecision(withWorkflowRunID(t, f.runID), ClaimGateDecisionParams{
		RunID: f.runID, NodeExecutionID: f.execID, ClaimID: "u-1", Decision: "approved",
	})
	require.NoError(t, err)
	assert.Equal(t, GateDecisionClaim{
		ClaimID: "u-1", Outcome: GateDecisionFinalizing, Decision: "approved", Result: "ok", AttachmentRefs: "{}",
		ApprovalID: approval.String(),
	}, got)
}

func TestClaimGateDecision_RefusalStaysNonRetryable(t *testing.T) {
	f := newGateFixture(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusConflict)
	})
	_, err := f.acts.ClaimGateDecision(withWorkflowRunID(t, f.runID), ClaimGateDecisionParams{
		RunID: f.runID, NodeExecutionID: f.execID, ClaimID: "u-1", Decision: "approved",
	})
	appErr, ok := err.(*temporal.ApplicationError)
	require.Truef(t, ok, "want the *ApplicationError itself, got %T: %v", err, err)
	assert.True(t, appErr.NonRetryable())
	assert.Equal(t, GateDecisionClaimRefusedType, appErr.Type())
}

func TestGateDecisionActivitiesRejectAForeignRun(t *testing.T) {
	f := newGateFixture(t, func(http.ResponseWriter, *http.Request) {})
	ctx := withWorkflowRunID(t, uuid.New())
	_, err := f.acts.OpenHumanGate(ctx, OpenHumanGateParams{RunID: f.runID, NodeExecutionID: f.execID})
	assert.Error(t, err)
	_, err = f.acts.ClaimGateDecision(ctx, ClaimGateDecisionParams{RunID: f.runID, NodeExecutionID: f.execID})
	assert.Error(t, err)
	assert.Zero(t, f.hits.Load(), "a foreign run reached the API")
}
