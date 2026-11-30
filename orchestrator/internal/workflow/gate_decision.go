package workflow

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/workflow"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/activity"
	"github.com/dangtrivan15/choruskube/orchestrator/internal/apiclient"
)

// UpdateGateDecision is the Workflow Update name every human gate's decision handler is
// registered under, once per run, unlike the signal protocol's per-execution channel name.
// Temporal rejects an update sent before any handler of its name is registered -- a signal sent
// before anyone reads it is simply buffered instead -- so a per-gate name would race the gate's
// own open against a decision that arrives first.
const UpdateGateDecision = "gate-decision"

// gateDecisionUpdateChange is the version marker gating the gate-open site's switch from
// UpdateNodeExecutionStatus to OpenGateForDecision. It does NOT gate handler registration itself:
// SetUpdateHandlerWithOptions issues no command and so never needs a version marker.
const gateDecisionUpdateChange = "gate-decision-update"

// The typed refusals an update's validator raises. A gate that is known but already decided also
// answers GateNotWaiting: the API's documented reply for it is the same text as for a gate that
// never took updates, so there is no fourth type.
const (
	GateUnknownType         = "GateUnknown"
	GateNotWaitingType      = "GateNotWaiting"
	GateDecisionExpiredType = "GateDecisionExpired"
)

// StorySpecMove carries a Story spec revision's bounds through to the claim; opaque to the
// workflow beyond its presence.
type StorySpecMove struct {
	FromVersion int    `json:"fromVersion"`
	ToVersion   int    `json:"toVersion"`
	Guidance    string `json:"guidance"`
}

// GateDecisionUpdate is gate-decision's input, field for field what the API server sends.
type GateDecisionUpdate struct {
	NodeExecutionID  string           `json:"nodeExecutionId"`
	Decision         string           `json:"decision"`
	Feedback         string           `json:"feedback"`
	AttachmentRefs   string           `json:"attachmentRefs,omitempty"`
	EditedCandidates *json.RawMessage `json:"editedCandidates,omitempty"`
	StorySpecMove    *StorySpecMove   `json:"storySpecMove,omitempty"`
	AcceptBy         time.Time        `json:"acceptBy"`
}

// GateDecisionOutcome is gate-decision's result, mirroring the claim activity's own response
// field for field.
type GateDecisionOutcome struct {
	ApprovalID     *string `json:"approvalId,omitempty"`
	Result         *string `json:"result,omitempty"`
	AttachmentRefs *string `json:"attachmentRefs,omitempty"`
}

// gateState is one open human gate's Update-intake bookkeeping, reachable from the update
// handler and validator by node execution id. takesUpdates is false for a gate the API did not
// confirm onto the Update path -- it is still registered, so its validator answers GateNotWaiting
// (a known gate, just not one accepting updates) rather than GateUnknown.
type gateState struct {
	takesUpdates bool
	waiting      bool
	decided      bool
	decisions    workflow.Channel
}

// gateDecisionResult is what the update handler sends on a gateState's decisions channel --
// either a claimed outcome or the claim activity's own exhausted-retries failure. The channel is
// buffered (capacity 1): the handler's Send must never block waiting for a receiver, since the
// gate's wait loop may have already returned (timeout, cancellation) by the time the claim lands.
type gateDecisionResult struct {
	outcome GateDecisionOutcome
	err     error
}

// gateRegistry is every open gate's Update-intake state, keyed by node execution id. One
// instance lives for the life of a run's workflow, since the handler is registered once.
type gateRegistry map[uuid.UUID]*gateState

// gateDecisionNamespace is the fixed namespace uuid.NewSHA1 derives every decision id from. Any
// value works as long as it never changes: changing it would derive a different decision id for
// the same update id on a workflow task replay, which the API would then see as a brand new claim.
var gateDecisionNamespace = uuid.MustParse("6f46b1f6-7e3c-4a7a-9a7a-2c6f6b4a7a3a")

// registerGateDecisionHandler binds the gate-decision update once, before the main loop can open
// any gate, so an update naming a gate id this registry has never heard of is answered
// GateUnknown by our own validator -- never "no handler registered", because the handler always
// exists first.
func registerGateDecisionHandler(
	ctx workflow.Context, reg gateRegistry, acts *activity.Activities, runID uuid.UUID,
) error {
	validate := func(ctx workflow.Context, update GateDecisionUpdate) error {
		return validateGateDecision(ctx, reg, update)
	}
	handle := func(ctx workflow.Context, update GateDecisionUpdate) (GateDecisionOutcome, error) {
		return handleGateDecision(ctx, reg, acts, runID, update)
	}
	// Abandon: a run cancelled mid-claim drops the claim as it drops a finalize, and its caller is
	// answered "run already ended" either way, so the SDK's default warning would only mislead.
	return workflow.SetUpdateHandlerWithOptions(ctx, UpdateGateDecision, handle,
		workflow.UpdateHandlerOptions{Validator: validate, UnfinishedPolicy: workflow.HandlerUnfinishedPolicyAbandon})
}

// validateGateDecision must stay side-effect-free: no activity, timer or GetVersion call, since a
// command issued from inside a validator wedges the run. workflow.Now and GetCurrentUpdateInfo
// are reads, not commands, so they are safe here.
func validateGateDecision(ctx workflow.Context, reg gateRegistry, update GateDecisionUpdate) error {
	execID, err := uuid.Parse(update.NodeExecutionID)
	if err != nil {
		return temporal.NewApplicationError(
			fmt.Sprintf("node execution id %q is not a UUID", update.NodeExecutionID), GateUnknownType)
	}
	gs, ok := reg[execID]
	if !ok {
		return temporal.NewApplicationError("gate is not known to this run", GateUnknownType)
	}
	if !gs.takesUpdates || !gs.waiting || gs.decided {
		return temporal.NewApplicationError("gate is not currently waiting for a decision update", GateNotWaitingType)
	}
	if workflow.Now(ctx).After(update.AcceptBy) {
		return temporal.NewApplicationError("decision update arrived past its accept-by deadline", GateDecisionExpiredType)
	}
	return nil
}

// handleGateDecision marks the gate decided before its first await, as its very first statement:
// a second update accepted in the same workflow task is its own coroutine, spawned but not run
// until this one yields, so by the time its validator actually runs it observes decided and is
// refused there -- the explicit re-check below is belt-and-suspenders for any ordering this
// reasoning missed.
func handleGateDecision(
	ctx workflow.Context, reg gateRegistry, acts *activity.Activities, runID uuid.UUID, update GateDecisionUpdate,
) (GateDecisionOutcome, error) {
	execID, err := uuid.Parse(update.NodeExecutionID)
	if err != nil {
		return GateDecisionOutcome{}, temporal.NewApplicationError(
			fmt.Sprintf("node execution id %q is not a UUID", update.NodeExecutionID), GateUnknownType)
	}
	gs, ok := reg[execID]
	if !ok || gs.decided {
		return GateDecisionOutcome{}, temporal.NewApplicationError(
			"gate is not currently waiting for a decision update", GateNotWaitingType)
	}
	gs.decided = true

	decisionID := uuid.NewSHA1(gateDecisionNamespace, []byte(workflow.GetCurrentUpdateInfo(ctx).ID))

	var storySpecMove *apiclient.GateClaimStorySpecMove
	if update.StorySpecMove != nil {
		storySpecMove = &apiclient.GateClaimStorySpecMove{
			FromVersion: update.StorySpecMove.FromVersion,
			ToVersion:   update.StorySpecMove.ToVersion,
			Guidance:    update.StorySpecMove.Guidance,
		}
	}

	claimCtx := workflow.WithActivityOptions(ctx, gateAPIActivityOptions())
	var resp apiclient.GateClaimResponse
	claimErr := workflow.ExecuteActivity(claimCtx, acts.ClaimGateDecision, activity.ClaimGateDecisionParams{
		RunID:           runID,
		NodeExecutionID: execID,
		Request: apiclient.GateClaimRequest{
			Decision:         update.Decision,
			Feedback:         update.Feedback,
			AttachmentRefs:   update.AttachmentRefs,
			EditedCandidates: update.EditedCandidates,
			StorySpecMove:    storySpecMove,
			DecisionID:       decisionID,
		},
	}).Get(ctx, &resp)

	if ctx.Err() != nil {
		// The workflow is ending; its end voids the claim on the API the same way a cancelled
		// signal-path finalize is abandoned. gs's wait loop sees the same cancellation and is
		// not listening any more either, so touching gs or its channel here would race nothing.
		return GateDecisionOutcome{}, ctx.Err()
	}

	if claimErr != nil {
		gs.decisions.Send(ctx, gateDecisionResult{err: fmt.Errorf("claim gate decision: %w", claimErr)})
		return GateDecisionOutcome{}, claimErr
	}

	outcome := GateDecisionOutcome{ApprovalID: resp.ApprovalID, Result: resp.Result, AttachmentRefs: resp.AttachmentRefs}
	gs.decisions.Send(ctx, gateDecisionResult{outcome: outcome})
	return outcome, nil
}
