package apiclient

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/google/uuid"
	"go.temporal.io/sdk/temporal"
)

// --- Human-gate decisions admitted as a Workflow Update ---

// GateOpenResponse is the part of the gate-open status write's response the workflow reads.
// DecisionIntakeConfirmed is absent, so false, until the API answers an update-intake request.
type GateOpenResponse struct {
	DecisionIntakeConfirmed bool `json:"decisionIntakeConfirmed"`
}

// OpenHumanGate writes a gate's awaiting_human status, asking the API whether it will route the
// gate's decisions to the workflow as an Update.
func (c *Client) OpenHumanGate(ctx context.Context, runID, execID uuid.UUID, finalizeMode *string, requestsUpdateIntake bool) (GateOpenResponse, error) {
	body := updateNodeExecRequest{
		Status:               "awaiting_human",
		FinalizeMode:         finalizeMode,
		RequestsUpdateIntake: requestsUpdateIntake,
	}
	resp, err := c.doJSON(ctx, http.MethodPut, fmt.Sprintf("/internal/runs/%s/node-executions/%s/status", runID, execID), body)
	if err != nil {
		return GateOpenResponse{}, fmt.Errorf("open human gate: %w", err)
	}
	var result GateOpenResponse
	if err := json.Unmarshal(resp, &result); err != nil {
		return GateOpenResponse{}, fmt.Errorf("unmarshal gate open response: %w", err)
	}
	return result, nil
}

// GateDecisionClaimRefusedType is the application error type of a decision claim the API answered
// with a 400, 404 or 409.
const GateDecisionClaimRefusedType = "GateDecisionClaimRefused"

// GateDecisionClaimRequest is the api-server's ClaimGateDecisionRequest, field for field.
type GateDecisionClaimRequest struct {
	ClaimID            string          `json:"claimId"`
	Decision           string          `json:"decision"`
	Feedback           string          `json:"feedback,omitempty"`
	AttachmentRefs     string          `json:"attachmentRefs,omitempty"`
	ApprovedCandidates json.RawMessage `json:"approvedCandidates,omitempty"`
	ListedDeletions    []uuid.UUID     `json:"listedDeletions,omitempty"`
	ConfirmedWaits     []uuid.UUID     `json:"confirmedWaits,omitempty"`
}

// GateDecisionClaimResponse is the api-server's GateDecisionClaimService.Claim, field for field.
type GateDecisionClaimResponse struct {
	ClaimID        string     `json:"claimId"`
	Outcome        string     `json:"outcome"`
	Decision       string     `json:"decision"`
	Result         string     `json:"result"`
	AttachmentRefs string     `json:"attachmentRefs"`
	ApprovalID     *uuid.UUID `json:"approvalId"`
}

// ClaimGateDecision records a gate decision's writes, idempotent on req.ClaimID. A 400, 404 or 409
// is the API refusing the claim itself, returned as the *ApplicationError unwrapped so the SDK
// does not retry it; any other failure stays retryable.
func (c *Client) ClaimGateDecision(ctx context.Context, runID, execID uuid.UUID, req GateDecisionClaimRequest) (GateDecisionClaimResponse, error) {
	path := fmt.Sprintf("/internal/runs/%s/node-executions/%s/claim-decision", runID, execID)
	resp, err := c.doJSONWith(ctx, c.untimedClient, http.MethodPost, path, req)
	if err != nil {
		var apiErr *APIError
		if errors.As(err, &apiErr) {
			switch apiErr.StatusCode {
			case http.StatusBadRequest, http.StatusNotFound, http.StatusConflict:
				return GateDecisionClaimResponse{}, temporal.NewNonRetryableApplicationError(
					"claim gate decision", GateDecisionClaimRefusedType, err)
			}
		}
		return GateDecisionClaimResponse{}, fmt.Errorf("claim gate decision: %w", err)
	}
	var result GateDecisionClaimResponse
	if err := json.Unmarshal(resp, &result); err != nil {
		return GateDecisionClaimResponse{}, fmt.Errorf("unmarshal gate decision claim: %w", err)
	}
	return result, nil
}
