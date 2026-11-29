package activity

import (
	"context"

	"github.com/google/uuid"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/apiclient"
)

// OpenedGate is OpenGateForDecision's result. DecisionIntake is the API's echoed marker; only
// "update" confirms the gate accepted a Workflow Update instead of the human-decision signal.
type OpenedGate struct {
	DecisionIntake string
}

// OpenGateForDecision opens a human gate asking for Workflow-Update decision intake. The caller
// falls back to the signal path on anything but an echoed "update" -- including this activity's
// own error, since the API may simply predate the field.
func (a *Activities) OpenGateForDecision(ctx context.Context, params UpdateNodeExecStatusParams) (OpenedGate, error) {
	if err := guardRun(ctx, params.RunID); err != nil {
		return OpenedGate{}, err
	}
	intake := "update"
	resp, err := a.client.OpenGate(ctx, params.RunID, params.NodeExecutionID, apiclient.OpenGateRequest{
		Status:         params.Status,
		FinalizeMode:   params.FinalizeMode,
		DecisionIntake: &intake,
	})
	if err != nil {
		return OpenedGate{}, err
	}
	return OpenedGate{DecisionIntake: resp.DecisionIntake}, nil
}

// ClaimGateDecisionParams names the gate and carries the decision claim body the API persists.
type ClaimGateDecisionParams struct {
	RunID           uuid.UUID
	NodeExecutionID uuid.UUID
	Request         apiclient.GateClaimRequest
}

// ClaimGateDecision makes the database writes for a decision accepted by Workflow Update, after
// Temporal has durably accepted it. Returns the client's error untouched: the SDK reads an
// error's retry class from its concrete type, so wrapping a rejection here would retry it.
func (a *Activities) ClaimGateDecision(ctx context.Context, params ClaimGateDecisionParams) (apiclient.GateClaimResponse, error) {
	if err := guardRun(ctx, params.RunID); err != nil {
		return apiclient.GateClaimResponse{}, err
	}
	resp, err := a.client.ClaimGateDecision(ctx, params.RunID, params.NodeExecutionID, params.Request)
	if err != nil {
		return apiclient.GateClaimResponse{}, err
	}
	return *resp, nil
}
