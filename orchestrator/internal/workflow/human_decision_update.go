package workflow

import (
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/workflow"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/activity"
)

// humanDecisionUpdateChange is the version marker of the "human-decision" Update handler: at
// DefaultVersion the run registers none, and its gates take decisions by signal only.
const humanDecisionUpdateChange = "human-decision-update"

// gateOpenRequestsUpdateIntakeChange is the version marker of a gate open that asks the API to
// send the gate's decisions as Updates. Only a run with the handler registered may ask: the API
// sends Updates to a confirmed gate, and a run without the handler rejects every one.
const gateOpenRequestsUpdateIntakeChange = "gate-open-requests-update-intake"

// HumanDecisionRefusedType is the application error type of a decision the workflow refuses.
const HumanDecisionRefusedType = "HumanDecisionRefused"

// gateIntake is one open gate's Update intake. Only the gate's wait and the Update handler write it.
type gateIntake struct {
	// confirmed: the API answered the gate open saying it sends this gate's decisions as Updates.
	confirmed bool
	// waiting: the gate's wait is open for a decision. False while an approval is applied.
	waiting bool
	// decided: a decision was admitted and no refusal has come back for it. The wait clears it
	// before every fresh wait, so a refused claim or approval leaves the gate open to the next one.
	decided bool
	claimID string
	// stopTimer ends the open wait's timeout; an admitted decision must not lose to the timer.
	stopTimer workflow.CancelFunc
	// outcomes carries intakeOutcome from the handler to the gate's wait.
	outcomes workflow.Channel
}

func newGateIntake(ctx workflow.Context, confirmed bool) *gateIntake {
	// One claim runs at a time, so one slot keeps the handler's send from ever blocking.
	return &gateIntake{confirmed: confirmed, outcomes: workflow.NewBufferedChannel(ctx, 1)}
}

// intakeOutcome is what an admitted decision's claim came back with: the decision to settle as if
// signalled, a refusal, or an error the claim's retries gave up on.
type intakeOutcome struct {
	claimID string
	signal  HumanDecisionSignal
	refused bool
	err     error
}

func refuseDecision(format string, args ...any) error {
	return temporal.NewApplicationError(fmt.Sprintf(format, args...), HumanDecisionRefusedType)
}

// admitHumanDecision is the Update's validator. It must stay read-only: the SDK skips validators
// on replay, so any state one changed would differ there.
func admitHumanDecision(gate *nodeTracker, u HumanDecisionUpdate) error {
	if u.Decision == "" {
		return refuseDecision("a decision is required")
	}
	if gate == nil || gate.status != "awaiting_human" || gate.preDecision != "" {
		return refuseDecision("node execution %q is not an open human gate of this run", u.NodeExecutionID)
	}
	in := gate.intake
	if in == nil || !in.confirmed {
		return refuseDecision("human gate %s has no confirmed update intake", u.NodeExecutionID)
	}
	if in.decided {
		return refuseDecision("human gate %s is already decided", u.NodeExecutionID)
	}
	if !in.waiting || gate.finalizing {
		return refuseDecision("human gate %s is not waiting for a decision", u.NodeExecutionID)
	}
	return nil
}

// claimDecisionActivityOptions bound a decision claim: once its retries give up, the gate's node fails.
// The decision is already accepted, so the retries must outlast an API restart, not just a blip.
func claimDecisionActivityOptions() workflow.ActivityOptions {
	return workflow.ActivityOptions{
		StartToCloseTimeout:    1 * time.Minute,
		ScheduleToCloseTimeout: 15 * time.Minute,
		RetryPolicy:            &temporal.RetryPolicy{MaximumInterval: 10 * time.Second},
	}
}

// openGateActivityOptions bound a gate-open write. A reply lost after the API commits the intake
// marker must be retried past an API restart, or the gate refuses every decision until it times out.
func openGateActivityOptions() workflow.ActivityOptions {
	return workflow.ActivityOptions{
		StartToCloseTimeout:    30 * time.Second,
		ScheduleToCloseTimeout: 15 * time.Minute,
		RetryPolicy:            &temporal.RetryPolicy{MaximumInterval: 10 * time.Second},
	}
}

// registerHumanDecisionUpdate registers the run's one "human-decision" Update handler past its
// version marker, and reports whether it did. findGate looks an open gate up by execution id.
func registerHumanDecisionUpdate(
	ctx workflow.Context, acts *activity.Activities, runID uuid.UUID, findGate func(uuid.UUID) *nodeTracker,
) (bool, error) {
	if workflow.GetVersion(ctx, humanDecisionUpdateChange, workflow.DefaultVersion, 1) < 1 {
		return false, nil
	}
	lookup := func(u HumanDecisionUpdate) (uuid.UUID, *nodeTracker) {
		execID, err := uuid.Parse(u.NodeExecutionID)
		if err != nil {
			return uuid.Nil, nil
		}
		return execID, findGate(execID)
	}
	validator := func(ctx workflow.Context, u HumanDecisionUpdate) error {
		// Checked at admission only: an admitted decision stands however long its claim then takes.
		if u.AcceptBy != nil && workflow.Now(ctx).After(*u.AcceptBy) {
			return refuseDecision("the decision on %s arrived after its accept-by time", u.NodeExecutionID)
		}
		_, gate := lookup(u)
		return admitHumanDecision(gate, u)
	}
	handler := func(ctx workflow.Context, u HumanDecisionUpdate) (HumanDecisionUpdateResult, error) {
		execID, gate := lookup(u)
		// Re-checked because the validator does not run on replay, and the handler starts later.
		if err := admitHumanDecision(gate, u); err != nil {
			return HumanDecisionUpdateResult{}, err
		}
		in := gate.intake
		in.decided = true
		in.claimID = workflow.GetCurrentUpdateInfo(ctx).ID
		if in.stopTimer != nil {
			in.stopTimer()
		}
		return claimHumanDecision(ctx, acts, runID, execID, in, u)
	}
	err := workflow.SetUpdateHandlerWithOptions(ctx, UpdateHumanDecision, handler,
		workflow.UpdateHandlerOptions{Validator: validator})
	if err != nil {
		return false, fmt.Errorf("register %s update handler: %w", UpdateHumanDecision, err)
	}
	return true, nil
}

// claimHumanDecision makes an admitted decision's writes on the API and hands the result to the
// gate's wait, which settles it exactly as it settles a signalled one.
func claimHumanDecision(
	ctx workflow.Context, acts *activity.Activities, runID, execID uuid.UUID, in *gateIntake, u HumanDecisionUpdate,
) (HumanDecisionUpdateResult, error) {
	claimID := in.claimID
	var claim activity.GateDecisionClaim
	err := workflow.ExecuteActivity(workflow.WithActivityOptions(ctx, claimDecisionActivityOptions()),
		acts.ClaimGateDecision, activity.ClaimGateDecisionParams{
			RunID:              runID,
			NodeExecutionID:    execID,
			ClaimID:            claimID,
			Decision:           u.Decision,
			Feedback:           u.Feedback,
			AttachmentRefs:     u.AttachmentRefs,
			ApprovedCandidates: u.ApprovedCandidates,
			ListedDeletions:    u.ListedDeletions,
			ConfirmedWaits:     u.ConfirmedWaits,
		}).Get(ctx, &claim)
	out := intakeOutcome{claimID: claimID}
	var appErr *temporal.ApplicationError
	switch {
	case err == nil:
		out.signal = HumanDecisionSignal{
			NodeExecutionID: execID.String(),
			Decision:        claim.Decision,
			Feedback:        claim.Result,
			AttachmentRefs:  claim.AttachmentRefs,
			ApprovalID:      claim.ApprovalID,
		}
	case ctx.Err() != nil:
		// The run is ending; its end settles the gate.
		return HumanDecisionUpdateResult{}, err
	case errors.As(err, &appErr) && appErr.Type() == activity.GateDecisionClaimRefusedType:
		out.refused = true
	default:
		out.err = err
	}
	in.outcomes.SendAsync(out)
	if err != nil {
		return HumanDecisionUpdateResult{}, err
	}
	return HumanDecisionUpdateResult{
		ClaimID: claim.ClaimID, Outcome: claim.Outcome, Decision: claim.Decision, ApprovalID: claim.ApprovalID,
	}, nil
}

// awaitIntakeOutcome waits for the outcome of the gate's admitted decision; false when the wait
// was stopped first, as when its gate is replaced or its run ends.
func awaitIntakeOutcome(ctx workflow.Context, in *gateIntake) (intakeOutcome, bool) {
	for {
		var out intakeOutcome
		got := false
		selector := workflow.NewSelector(ctx)
		selector.AddReceive(in.outcomes, func(ch workflow.ReceiveChannel, _ bool) {
			ch.Receive(ctx, &out)
			got = true
		})
		selector.AddReceive(ctx.Done(), func(workflow.ReceiveChannel, bool) {})
		selector.Select(ctx)
		if !got {
			return intakeOutcome{}, false
		}
		if out.claimID == in.claimID {
			return out, true
		}
	}
}
