package apiclient

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.temporal.io/sdk/temporal"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/state"
)

func TestUpdateNodeExecution_NeverSendsAnUpdateIntakeRequest(t *testing.T) {
	_, client := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		assert.NotContains(t, body, "requestsUpdateIntake")
		w.WriteHeader(http.StatusOK)
	})
	mode := "async"
	require.NoError(t, client.UpdateNodeExecution(context.Background(), uuid.New(), uuid.New(),
		state.UpdateNodeExecutionParams{Status: "awaiting_human", FinalizeMode: &mode}))
}

func TestOpenHumanGate(t *testing.T) {
	runID, execID := uuid.New(), uuid.New()
	mode := "async"
	for name, tc := range map[string]struct {
		response string
		want     bool
	}{
		"unanswered": {`{"id":"` + execID.String() + `","status":"awaiting_human"}`, false},
		"confirmed":  {`{"status":"awaiting_human","decisionIntakeConfirmed":true}`, true},
		"declined":   {`{"status":"awaiting_human","decisionIntakeConfirmed":false}`, false},
	} {
		t.Run(name, func(t *testing.T) {
			_, client := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
				assert.Equal(t, http.MethodPut, r.Method)
				assert.Equal(t, fmt.Sprintf("/internal/runs/%s/node-executions/%s/status", runID, execID), r.URL.Path)
				raw, _ := io.ReadAll(r.Body)
				assert.JSONEq(t, `{"status":"awaiting_human","finalizeMode":"async","requestsUpdateIntake":true}`, string(raw))
				w.WriteHeader(http.StatusOK)
				w.Write([]byte(tc.response))
			})
			got, err := client.OpenHumanGate(context.Background(), runID, execID, &mode, true)
			require.NoError(t, err)
			assert.Equal(t, GateOpenResponse{DecisionIntakeConfirmed: tc.want}, got)
		})
	}
}

func TestClaimGateDecision_SendsTheClaimAndMapsTheAnswer(t *testing.T) {
	runID, execID, approvalID, deletion := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	client := newAuthedServer(t, func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, http.MethodPost, r.Method)
		assert.Equal(t, fmt.Sprintf("/internal/runs/%s/node-executions/%s/claim-decision", runID, execID), r.URL.Path)
		raw, _ := io.ReadAll(r.Body)
		assert.JSONEq(t, fmt.Sprintf(`{
			"claimId": "u-1", "decision": "approved", "feedback": "ship it", "attachmentRefs": "{}",
			"approvedCandidates": {"epics": []}, "listedDeletions": ["%s"]
		}`, deletion), string(raw))
		fmt.Fprintf(w, `{"claimId":"u-1","outcome":"finalizing","decision":"approved","result":"ship it",
			"attachmentRefs":"{}","approvalId":"%s"}`, approvalID)
	})

	got, err := client.ClaimGateDecision(context.Background(), runID, execID, GateDecisionClaimRequest{
		ClaimID: "u-1", Decision: "approved", Feedback: "ship it", AttachmentRefs: "{}",
		ApprovedCandidates: json.RawMessage(`{"epics": []}`), ListedDeletions: []uuid.UUID{deletion},
	})

	require.NoError(t, err)
	assert.Equal(t, GateDecisionClaimResponse{
		ClaimID: "u-1", Outcome: "finalizing", Decision: "approved", Result: "ship it", AttachmentRefs: "{}",
		ApprovalID: &approvalID,
	}, got)
}

func TestClaimGateDecision_RetryClassByStatus(t *testing.T) {
	for _, tc := range []struct {
		status       int
		nonRetryable bool
	}{
		{http.StatusBadRequest, true},
		{http.StatusNotFound, true},
		{http.StatusConflict, true},
		{http.StatusForbidden, false},
		{http.StatusInternalServerError, false},
		{http.StatusServiceUnavailable, false},
	} {
		t.Run(http.StatusText(tc.status), func(t *testing.T) {
			client := newAuthedServer(t, func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
			})
			_, err := client.ClaimGateDecision(context.Background(), uuid.New(), uuid.New(),
				GateDecisionClaimRequest{ClaimID: "u-1", Decision: "approved"})
			require.Error(t, err)
			appErr, ok := err.(*temporal.ApplicationError)
			if !tc.nonRetryable {
				assert.False(t, ok, "a %d must stay retryable, got %v", tc.status, err)
				return
			}
			require.Truef(t, ok, "want the *ApplicationError itself, got %T: %v", err, err)
			assert.True(t, appErr.NonRetryable())
			assert.Equal(t, GateDecisionClaimRefusedType, appErr.Type())
		})
	}
}

func newAuthedServer(t *testing.T, handler http.HandlerFunc) *Client {
	t.Helper()
	server, _ := newTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, "Bearer orchestrator-secret", r.Header.Get("Authorization"))
		handler(w, r)
	})
	return NewAuthenticatedClient(server.URL, "orchestrator-secret")
}
