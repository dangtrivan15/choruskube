package workflow

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/mock"
	temporalactivity "go.temporal.io/sdk/activity"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/testsuite"
	"go.temporal.io/sdk/workflow"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/activity"
)

// sentUpdate records what the test environment's callbacks reported for one Update.
type sentUpdate struct {
	accepted  bool
	rejected  error
	completed bool
	result    any
	err       error
}

// updateGate sends a "human-decision" Update for g's gate after the given delay.
func (s *DAGExecutorTestSuite) updateGate(g gateRun, after time.Duration, updateID string, u HumanDecisionUpdate) *sentUpdate {
	if u.NodeExecutionID == "" {
		u.NodeExecutionID = g.exec.String()
	}
	sent := &sentUpdate{}
	s.env.RegisterDelayedCallback(func() {
		s.sendUpdate(updateID, u, sent)
	}, after)
	return sent
}

func (s *DAGExecutorTestSuite) sendUpdate(updateID string, u HumanDecisionUpdate, sent *sentUpdate) {
	s.env.UpdateWorkflow(UpdateHumanDecision, updateID, &testsuite.TestUpdateCallback{
		OnAccept: func() { sent.accepted = true },
		OnReject: func(err error) { sent.rejected = err },
		OnComplete: func(result any, err error) {
			sent.completed, sent.result, sent.err = true, result, err
		},
	}, u)
}

// refusedBy asserts the Update was rejected by the validator with a message containing want.
func (s *DAGExecutorTestSuite) refusedBy(sent *sentUpdate, want string) {
	s.False(sent.accepted, "the update was admitted")
	var appErr *temporal.ApplicationError
	if s.ErrorAs(sent.rejected, &appErr) {
		s.Equal(HumanDecisionRefusedType, appErr.Type())
		s.Contains(appErr.Message(), want)
	}
}

// expectDecisionApplied pins the plain-decision path a decided claim takes, shared with the signal.
func (s *DAGExecutorTestSuite) expectDecisionApplied(g gateRun, decision, result, refs string) {
	s.expectGateCompleted(g, result, refs)
	s.anyOtherStatusWrite()
	s.env.OnActivity("SetNodeDecision", mock.Anything, mock.MatchedBy(func(p activity.SetNodeDecisionParams) bool {
		return p.NodeExecutionID == g.exec && p.Decision == decision
	})).Return(nil).Once()
	s.decisionReads(g, decision)
}

// TestHumanDecisionUpdateNotRegisteredBeforeTheMarker: a history recorded before the Update's
// marker registers no handler and never asks for update intake, so an Update is unknown to it.
func (s *DAGExecutorTestSuite) TestHumanDecisionUpdateNotRegisteredBeforeTheMarker() {
	g := s.newGateRun(3600)
	s.intakeConfirmed = true
	// Not .Maybe(): AfterTest's AssertExpectations is what fails a run that skips this call.
	s.env.OnGetVersion(humanDecisionUpdateChange, workflow.DefaultVersion, workflow.Version(1)).
		Return(workflow.DefaultVersion).Once()

	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.MatchedBy(func(p activity.UpdateNodeExecStatusParams) bool {
		return p.NodeExecutionID == g.exec && p.Status == "awaiting_human" && *p.FinalizeMode == "async"
	})).Return(nil).Once()
	s.expectDecisionApplied(g, "approved", "reviewer feedback", "{}")
	sent := s.updateGate(g, time.Minute, "u1", HumanDecisionUpdate{Decision: "approved"})
	s.signalGate(g, 2*time.Minute, "approved", "")

	s.runGate(g)

	s.assertCompleted()
	s.False(sent.accepted, "an update reached a run without the handler")
	if s.Error(sent.rejected) {
		s.Contains(sent.rejected.Error(), "unknown update")
	}
	s.Empty(s.openedGates(), "a run without the handler asked for update intake")
	s.Empty(s.claimedDecisions())
}

// TestHumanDecisionUpdateRefusedWithoutConfirmedIntake: past the marker the handler is
// registered and the gate asks for intake, but until the API confirms it every decision is refused.
func (s *DAGExecutorTestSuite) TestHumanDecisionUpdateRefusedWithoutConfirmedIntake() {
	g := s.newGateRun(3600)

	s.expectGateOpened(g)
	s.expectDecisionApplied(g, "approved", "reviewer feedback", "{}")
	sent := s.updateGate(g, time.Minute, "u1", HumanDecisionUpdate{Decision: "approved"})
	s.signalGate(g, 2*time.Minute, "approved", "")

	s.runGate(g)

	s.assertCompleted()
	s.refusedBy(sent, "no confirmed update intake")
	s.Empty(s.claimedDecisions())
}

// TestHumanDecisionUpdateGateOpenRetriesPastAnAPIRestart: a gate-open write that keeps failing for
// longer than the run's other writes retry still confirms intake, so the gate takes an Update.
func (s *DAGExecutorTestSuite) TestHumanDecisionUpdateGateOpenRetriesPastAnAPIRestart() {
	g := s.newGateRun(3600)
	s.intakeConfirmed = true
	failures := 0
	s.onGateOpen = func(context.Context, activity.OpenHumanGateParams) error {
		if failures < 5 {
			failures++
			return errors.New("api error 503: unavailable")
		}
		return nil
	}
	starts := s.recordStarts(nil)

	// Not expectGateOpened: AfterTest pins a single open call, and this gate's open is retried.
	s.expectDecisionApplied(g, "approved", "", "{}")
	sent := s.updateGate(g, 2*time.Minute, "u1", HumanDecisionUpdate{Decision: "approved"})

	s.runGate(g)

	s.assertCompleted()
	s.True(sent.accepted, "the retried gate open left the gate without confirmed intake")
	s.True(sent.completed)
	s.NoError(sent.err)
	s.Len(s.claimedDecisions(), 1)
	opens := s.openedGates()
	s.Require().Len(opens, 6)
	for _, p := range opens {
		s.Equal(g.exec, p.NodeExecutionID)
		s.Equal(asyncMode, p.FinalizeMode)
		s.True(p.RequestsUpdateIntake)
	}
	infos, _ := starts.of("OpenHumanGate")
	s.Require().Len(infos, 6)
	s.Equal(30*time.Second, infos[0].StartToCloseTimeout)
	s.Equal(15*time.Minute, infos[0].ScheduleToCloseTimeout)
}

// TestHumanDecisionUpdateAdmitsOneDecision: with intake confirmed, the first decision is admitted
// and claimed, and a second one arriving while it is claimed is refused.
func (s *DAGExecutorTestSuite) TestHumanDecisionUpdateAdmitsOneDecision() {
	g := s.newGateRun(3600)
	s.intakeConfirmed = true

	s.expectGateOpened(g)
	s.expectDecisionApplied(g, "approved", "ship it", `{"a.png":"runs/x/a.png"}`)
	first, second := &sentUpdate{}, &sentUpdate{}
	s.env.RegisterDelayedCallback(func() {
		s.sendUpdate("u1", HumanDecisionUpdate{
			NodeExecutionID: g.exec.String(), Decision: "approved", Feedback: "ship it",
			AttachmentRefs: `{"a.png":"runs/x/a.png"}`,
		}, first)
		s.sendUpdate("u2", HumanDecisionUpdate{NodeExecutionID: g.exec.String(), Decision: "rejected"}, second)
	}, time.Minute)

	s.runGate(g)

	s.assertCompleted()
	s.True(first.accepted)
	s.True(first.completed)
	s.NoError(first.err)
	s.refusedBy(second, "already decided")
	s.Len(s.claimedDecisions(), 1)
	s.env.AssertActivityNotCalled(s.T(), "PlanGateFinalize", mock.Anything, mock.Anything)
}

// TestHumanDecisionUpdateRefusedPastItsAcceptBy: an Update the workflow first sees after its
// accept-by time is refused, so a sender that already answered "nothing was recorded" stays right;
// one inside its accept-by time is admitted.
func (s *DAGExecutorTestSuite) TestHumanDecisionUpdateRefusedPastItsAcceptBy() {
	g := s.newGateRun(3600)
	s.intakeConfirmed = true
	start := s.env.Now()
	stale, fresh := start.Add(30*time.Second), start.Add(3*time.Minute)

	s.expectGateOpened(g)
	s.expectDecisionApplied(g, "approved", "", "{}")
	late := s.updateGate(g, time.Minute, "u1", HumanDecisionUpdate{Decision: "approved", AcceptBy: &stale})
	onTime := s.updateGate(g, 2*time.Minute, "u2", HumanDecisionUpdate{Decision: "approved", AcceptBy: &fresh})

	s.runGate(g)

	s.assertCompleted()
	s.refusedBy(late, "after its accept-by time")
	s.True(onTime.accepted)
	s.NoError(onTime.err)
	s.Len(s.claimedDecisions(), 1)
}

// TestHumanDecisionUpdateClaimCarriesTheDecision: the claim names the run's gate, passes the
// decision through unchanged, and is keyed by the Update's own id on every attempt.
func (s *DAGExecutorTestSuite) TestHumanDecisionUpdateClaimCarriesTheDecision() {
	g := s.newGateRun(3600)
	s.intakeConfirmed = true
	starts := s.recordStarts(nil)
	attempts := 0
	s.claimDecision = func(p activity.ClaimGateDecisionParams) (activity.GateDecisionClaim, error) {
		if attempts++; attempts < 3 {
			return activity.GateDecisionClaim{}, errors.New("api error 503: unavailable")
		}
		return activity.GateDecisionClaim{
			ClaimID: p.ClaimID, Outcome: activity.GateDecisionDecided, Decision: "approved", Result: "ship it",
			AttachmentRefs: "{}",
		}, nil
	}
	deletion, wait := uuid.New(), uuid.New()
	u := HumanDecisionUpdate{
		Decision: "approved", Feedback: "ship it", AttachmentRefs: "{}",
		ApprovedCandidates: json.RawMessage(`{"epics":[]}`),
		ListedDeletions:    []uuid.UUID{deletion}, ConfirmedWaits: []uuid.UUID{wait},
	}

	s.expectGateOpened(g)
	s.expectDecisionApplied(g, "approved", "ship it", "{}")
	sent := s.updateGate(g, time.Minute, "update-7f3a", u)

	s.runGate(g)

	s.assertCompleted()
	s.Require().True(sent.completed)
	s.NoError(sent.err)
	s.Equal(HumanDecisionUpdateResult{ClaimID: "update-7f3a", Outcome: "decided", Decision: "approved"}, sent.result)
	want := activity.ClaimGateDecisionParams{
		RunID: g.runID, NodeExecutionID: g.exec, ClaimID: "update-7f3a",
		Decision: "approved", Feedback: "ship it", AttachmentRefs: "{}",
		ApprovedCandidates: json.RawMessage(`{"epics":[]}`),
		ListedDeletions:    []uuid.UUID{deletion}, ConfirmedWaits: []uuid.UUID{wait},
	}
	s.Equal([]activity.ClaimGateDecisionParams{want, want, want}, s.claimedDecisions())
	infos, _ := starts.of("ClaimGateDecision")
	s.Require().Len(infos, 3)
	s.Equal(time.Minute, infos[0].StartToCloseTimeout)
	s.Equal(15*time.Minute, infos[0].ScheduleToCloseTimeout)
	s.NotEqual(finalizeWorkerQueue, infos[0].TaskQueue)
}

// TestHumanDecisionUpdateClaimGivesUpFailsTheNode: a claim whose retries run out fails the gate's
// node, as a held-approval claim that gives up does, and the Update fails with it.
func (s *DAGExecutorTestSuite) TestHumanDecisionUpdateClaimGivesUpFailsTheNode() {
	g := s.newGateRun(3600)
	s.intakeConfirmed = true
	s.claimDecision = func(activity.ClaimGateDecisionParams) (activity.GateDecisionClaim, error) {
		return activity.GateDecisionClaim{}, errors.New("api error 500: database unavailable")
	}

	s.expectGateOpened(g)
	s.expectGateFailed(g, "claim gate decision")
	s.anyOtherStatusWrite()
	sent := s.updateGate(g, time.Minute, "u1", HumanDecisionUpdate{Decision: "approved"})

	s.runGate(g)

	s.assertCompleted()
	s.True(sent.accepted)
	s.True(sent.completed)
	s.Error(sent.err)
	// The claim's budget is time, not attempts; the test environment ends retries at its own cap.
	s.Greater(len(s.claimedDecisions()), 5, "the claim's retry budget")
	s.env.AssertActivityNotCalled(s.T(), "SetNodeDecision", mock.Anything, mock.Anything)
}

// gateWaitWithIntake is gateWaitAlone for a gate whose update intake is confirmed, with the run's
// Update handler registered, so an Update can decide it.
func gateWaitWithIntake(ctx workflow.Context, runID, execID, nodeID uuid.UUID) (bool, error) {
	gate := &nodeTracker{status: "awaiting_human", execID: execID, intake: newGateIntake(ctx, true)}
	var acts *activity.Activities
	_, err := registerHumanDecisionUpdate(ctx, acts, runID, func(id uuid.UUID) *nodeTracker {
		if id == execID {
			return gate
		}
		return nil
	})
	if err != nil {
		return false, err
	}
	sent, err := waitAlone(ctx, runID, execID, nodeID, &gate.finalizing, gate.intake)
	if err != nil {
		return false, err
	}
	// Without this the workflow ends before the cancelled claim returns, and the Update's own end goes unseen.
	waitCtx, _ := workflow.NewDisconnectedContext(ctx)
	if err := workflow.Await(waitCtx, func() bool { return workflow.AllHandlersFinished(waitCtx) }); err != nil {
		return false, err
	}
	return sent, nil
}

// TestHumanDecisionUpdateCancelledWhileClaimingAbandons: a workflow cancelled while an admitted
// decision's claim is still retrying ends the gate's wait without a completion or a decision, as a
// cancelled held-approval claim does; the Update fails with the cancel, not with a claim error.
func (s *DAGExecutorTestSuite) TestHumanDecisionUpdateCancelledWhileClaimingAbandons() {
	g := gateRun{runID: s.dagRunID(), node: uuid.New(), exec: uuid.New()}
	s.claimDecision = func(activity.ClaimGateDecisionParams) (activity.GateDecisionClaim, error) {
		return activity.GateDecisionClaim{}, errors.New("api error 500: database unavailable")
	}
	sent := s.updateGate(g, time.Minute, "u1", HumanDecisionUpdate{Decision: "approved"})
	// Lands in the claim's retry backoff (attempts at 60s, 61s, 63s, 67s), long before its
	// schedule-to-close budget would run out and fail the gate instead.
	s.env.RegisterDelayedCallback(s.env.CancelWorkflow, time.Minute+5*time.Second)

	s.env.ExecuteWorkflow(gateWaitWithIntake, g.runID, g.exec, g.node)

	s.True(s.env.IsWorkflowCompleted())
	var completionSent bool
	s.NoError(s.env.GetWorkflowResult(&completionSent))
	s.False(completionSent, "a cancelled claim failed or completed the gate")
	s.True(sent.accepted)
	s.Require().True(sent.completed, "the cancelled claim left its Update unanswered")
	s.True(temporal.IsCanceledError(sent.err), "the Update ended with %v, not the cancel", sent.err)
	s.Len(s.claimedDecisions(), 3, "the claim went on retrying past the cancel")
	s.env.AssertActivityNotCalled(s.T(), "SetNodeDecision", mock.Anything, mock.Anything)
}

// TestHumanDecisionUpdateRunCancelledWhileClaimingSkipsTheGate: a run cancelled while an admitted
// decision's claim is still retrying skips the gate as it skips any open one, never fails it or
// applies the decision, and ends without answering the Update, whose claim never committed.
func (s *DAGExecutorTestSuite) TestHumanDecisionUpdateRunCancelledWhileClaimingSkipsTheGate() {
	g := s.newGateRun(3600)
	s.intakeConfirmed = true
	s.claimDecision = func(activity.ClaimGateDecisionParams) (activity.GateDecisionClaim, error) {
		return activity.GateDecisionClaim{}, errors.New("api error 500: database unavailable")
	}
	var statuses []string
	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.Anything).Return(
		func(_ context.Context, p activity.UpdateNodeExecStatusParams) error {
			statuses = append(statuses, p.Status)
			return nil
		}).Maybe()

	s.expectGateOpened(g)
	sent := s.updateGate(g, time.Minute, "u1", HumanDecisionUpdate{Decision: "approved"})
	s.env.RegisterDelayedCallback(func() { s.env.SignalWorkflow(SignalCancel, nil) }, time.Minute+5*time.Second)

	s.runGate(g)

	s.assertCompleted()
	s.Equal([]string{"skipped"}, statuses)
	s.True(sent.accepted)
	// The run ends with the handler still claiming; its sender is told the run already ended.
	s.False(sent.completed, "the Update was answered though its claim never committed")
	s.env.AssertActivityNotCalled(s.T(), "SetNodeDecision", mock.Anything, mock.Anything)
}

// TestHumanDecisionUpdateStopsTheTimeout: once a decision is admitted, the gate's timeout passing
// while the claim retries does not time the gate out.
func (s *DAGExecutorTestSuite) TestHumanDecisionUpdateStopsTheTimeout() {
	g := s.newGateRun(600)
	s.intakeConfirmed = true
	attempts := 0
	s.claimDecision = func(p activity.ClaimGateDecisionParams) (activity.GateDecisionClaim, error) {
		// Four retries carry the claim past the gate's timeout, two seconds after the decision.
		if attempts++; attempts < 5 {
			return activity.GateDecisionClaim{}, errors.New("api error 503: unavailable")
		}
		return activity.GateDecisionClaim{
			ClaimID: p.ClaimID, Outcome: activity.GateDecisionDecided, Decision: "approved", Result: "late but fine",
		}, nil
	}
	starts := s.recordStarts(nil)

	s.expectGateOpened(g)
	s.expectDecisionApplied(g, "approved", "late but fine", "{}")
	sent := s.updateGate(g, 598*time.Second, "u1", HumanDecisionUpdate{Decision: "approved"})

	s.runGate(g)

	s.assertCompleted()
	s.True(sent.completed)
	s.NoError(sent.err)
	_, opened := starts.of("OpenHumanGate")
	_, at := starts.of("ClaimGateDecision")
	s.Require().Len(opened, 1)
	s.Require().Len(at, 5)
	s.True(at[4].After(opened[0].Add(600*time.Second)), "the last claim attempt ran before the gate's timeout")
}

// TestHumanDecisionUpdateRefusedApprovalClearsTheMark: an admitted approval the API refuses to
// finalize leaves the gate undecided, so the next decision is admitted.
func (s *DAGExecutorTestSuite) TestHumanDecisionUpdateRefusedApprovalClearsTheMark() {
	g := s.newGateRun(3600)
	s.intakeConfirmed = true
	s.claimDecision = func(p activity.ClaimGateDecisionParams) (activity.GateDecisionClaim, error) {
		if p.ClaimID == "u1" {
			return activity.GateDecisionClaim{
				ClaimID: p.ClaimID, Outcome: activity.GateDecisionFinalizing, Decision: "approved", ApprovalID: "s1",
			}, nil
		}
		return activity.GateDecisionClaim{ClaimID: p.ClaimID, Outcome: activity.GateDecisionDecided, Decision: "rejected"}, nil
	}
	second := &sentUpdate{}
	s.recordStarts(func(info *temporalactivity.Info) {
		if info.ActivityType.Name == "RefuseGateApproval" {
			s.env.RegisterDelayedCallback(func() {
				s.sendUpdate("u2", HumanDecisionUpdate{NodeExecutionID: g.exec.String(), Decision: "rejected"}, second)
			}, time.Minute)
		}
	})

	s.expectGateOpened(g)
	s.expectPlan(g, "s1", activity.GatePlan{Outcome: activity.GatePlanRefused, Reason: "the roadmap has an empty title"})
	s.expectRefuse(g, "s1", func(r string) bool { return r == "the roadmap has an empty title" }, nil)
	s.expectDecisionApplied(g, "rejected", "", "{}")
	first := s.updateGate(g, time.Minute, "u1", HumanDecisionUpdate{Decision: "approved"})

	s.runGate(g)

	s.assertCompleted()
	s.True(first.completed)
	s.Equal(HumanDecisionUpdateResult{ClaimID: "u1", Outcome: "finalizing", Decision: "approved", ApprovalID: "s1"}, first.result)
	s.True(second.accepted, "the refused approval left the gate decided")
	s.True(second.completed)
	s.Len(s.claimedDecisions(), 2)
}

// TestHumanDecisionUpdateRefusedClaimClearsTheMark: a claim the API refuses outright is not
// retried, fails its Update, and leaves the gate waiting for the next decision.
func (s *DAGExecutorTestSuite) TestHumanDecisionUpdateRefusedClaimClearsTheMark() {
	g := s.newGateRun(3600)
	s.intakeConfirmed = true
	s.claimDecision = func(p activity.ClaimGateDecisionParams) (activity.GateDecisionClaim, error) {
		if p.ClaimID == "u1" {
			return activity.GateDecisionClaim{}, temporal.NewNonRetryableApplicationError(
				"claim gate decision", activity.GateDecisionClaimRefusedType, errors.New("api error 409"))
		}
		return activity.GateDecisionClaim{ClaimID: p.ClaimID, Outcome: activity.GateDecisionDecided, Decision: "approved"}, nil
	}

	s.expectGateOpened(g)
	s.expectDecisionApplied(g, "approved", "", "{}")
	first := s.updateGate(g, time.Minute, "u1", HumanDecisionUpdate{Decision: "approved"})
	second := s.updateGate(g, 2*time.Minute, "u2", HumanDecisionUpdate{Decision: "approved"})

	s.runGate(g)

	s.assertCompleted()
	s.True(first.completed)
	s.Error(first.err)
	s.True(second.accepted, "the refused claim left the gate decided")
	s.NoError(second.err)
	s.Len(s.claimedDecisions(), 2, "a refused claim was retried")
}

func TestAdmitHumanDecision(t *testing.T) {
	exec := uuid.New().String()
	open := func(edit func(*nodeTracker)) *nodeTracker {
		gate := &nodeTracker{status: "awaiting_human", intake: &gateIntake{confirmed: true, waiting: true}}
		if edit != nil {
			edit(gate)
		}
		return gate
	}
	decide := HumanDecisionUpdate{NodeExecutionID: exec, Decision: "approved"}
	cases := []struct {
		name   string
		gate   *nodeTracker
		update HumanDecisionUpdate
		refuse string
	}{
		{"an open, confirmed, waiting gate", open(nil), decide, ""},
		{"no decision", open(nil), HumanDecisionUpdate{NodeExecutionID: exec}, "a decision is required"},
		{"no such gate", nil, decide, "not an open human gate"},
		{"an agent node", open(func(g *nodeTracker) { g.status = "running" }), decide, "not an open human gate"},
		{"a pre-decided gate", open(func(g *nodeTracker) { g.preDecision = "approved" }), decide, "not an open human gate"},
		{"no intake asked for", open(func(g *nodeTracker) { g.intake = nil }), decide, "no confirmed update intake"},
		{"intake unconfirmed", open(func(g *nodeTracker) { g.intake.confirmed = false }), decide, "no confirmed update intake"},
		{"already decided", open(func(g *nodeTracker) { g.intake.decided = true }), decide, "already decided"},
		{"not waiting", open(func(g *nodeTracker) { g.intake.waiting = false }), decide, "not waiting"},
		{"finalizing", open(func(g *nodeTracker) { g.finalizing = true }), decide, "not waiting"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := admitHumanDecision(tc.gate, tc.update)
			if tc.refuse == "" {
				assert.NoError(t, err)
				return
			}
			var appErr *temporal.ApplicationError
			if assert.ErrorAs(t, err, &appErr) {
				assert.Equal(t, HumanDecisionRefusedType, appErr.Type())
				assert.True(t, strings.Contains(appErr.Message(), tc.refuse), appErr.Message())
			}
		})
	}
}
