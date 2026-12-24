package activity

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/apiclient"
)

// The outcomes a decision claim answers with, in GateDecisionClaim.Outcome.
const (
	GateDecisionDecided    = "decided"
	GateDecisionFinalizing = "finalizing"
)

type OpenHumanGateParams struct {
	RunID                uuid.UUID `json:"runId"`
	NodeExecutionID      uuid.UUID `json:"nodeExecutionId"`
	FinalizeMode         *string   `json:"finalizeMode,omitempty"`
	RequestsUpdateIntake bool      `json:"requestsUpdateIntake"`
}

type OpenHumanGateResult struct {
	DecisionIntakeConfirmed bool `json:"decisionIntakeConfirmed"`
}

// OpenHumanGate is the gate-open status write that also asks the API for update intake.
func (a *Activities) OpenHumanGate(ctx context.Context, p OpenHumanGateParams) (OpenHumanGateResult, error) {
	if err := guardRun(ctx, p.RunID); err != nil {
		return OpenHumanGateResult{}, err
	}
	resp, err := a.client.OpenHumanGate(ctx, p.RunID, p.NodeExecutionID, p.FinalizeMode, p.RequestsUpdateIntake)
	if err != nil {
		return OpenHumanGateResult{}, err
	}
	return OpenHumanGateResult(resp), nil
}

type ClaimGateDecisionParams struct {
	RunID              uuid.UUID       `json:"runId"`
	NodeExecutionID    uuid.UUID       `json:"nodeExecutionId"`
	ClaimID            string          `json:"claimId"`
	Decision           string          `json:"decision"`
	Feedback           string          `json:"feedback,omitempty"`
	AttachmentRefs     string          `json:"attachmentRefs,omitempty"`
	ApprovedCandidates json.RawMessage `json:"approvedCandidates,omitempty"`
	ListedDeletions    []uuid.UUID     `json:"listedDeletions,omitempty"`
	ConfirmedWaits     []uuid.UUID     `json:"confirmedWaits,omitempty"`
}

// GateDecisionClaim is what a claim recorded. ApprovalID is "" unless Outcome is
// GateDecisionFinalizing.
type GateDecisionClaim struct {
	ClaimID        string `json:"claimId"`
	Outcome        string `json:"outcome"`
	Decision       string `json:"decision"`
	Result         string `json:"result"`
	AttachmentRefs string `json:"attachmentRefs"`
	ApprovalID     string `json:"approvalId"`
}

// ClaimGateDecision returns the client's error untouched: a refused claim is a non-retryable
// *ApplicationError, and wrapping it would make the SDK retry it.
func (a *Activities) ClaimGateDecision(ctx context.Context, p ClaimGateDecisionParams) (GateDecisionClaim, error) {
	if err := guardRun(ctx, p.RunID); err != nil {
		return GateDecisionClaim{}, err
	}
	resp, err := a.client.ClaimGateDecision(ctx, p.RunID, p.NodeExecutionID, apiclient.GateDecisionClaimRequest{
		ClaimID:            p.ClaimID,
		Decision:           p.Decision,
		Feedback:           p.Feedback,
		AttachmentRefs:     p.AttachmentRefs,
		ApprovedCandidates: p.ApprovedCandidates,
		ListedDeletions:    p.ListedDeletions,
		ConfirmedWaits:     p.ConfirmedWaits,
	})
	if err != nil {
		return GateDecisionClaim{}, err
	}
	claim := GateDecisionClaim{
		ClaimID:        resp.ClaimID,
		Outcome:        resp.Outcome,
		Decision:       resp.Decision,
		Result:         resp.Result,
		AttachmentRefs: resp.AttachmentRefs,
	}
	if resp.ApprovalID != nil {
		claim.ApprovalID = resp.ApprovalID.String()
	}
	return claim, nil
}

// GateDecisionClaimRefusedType types the error of a decision claim the API refused outright.
const GateDecisionClaimRefusedType = apiclient.GateDecisionClaimRefusedType
