package workflow

import (
	"fmt"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/mock"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/testsuite"
	"go.temporal.io/sdk/workflow"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/activity"
	"github.com/dangtrivan15/choruskube/orchestrator/internal/apiclient"
)

// --- Update-path test helpers, layered on gateRun/newGateRun/runGate from
// dag_executor_finalize_test.go ---

// expectGateOpenedForUpdate stubs OpenGateForDecision confirming Workflow-Update intake.
func (s *DAGExecutorTestSuite) expectGateOpenedForUpdate(g gateRun) {
	s.env.OnActivity("OpenGateForDecision", mock.Anything, mock.MatchedBy(func(p activity.UpdateNodeExecStatusParams) bool {
		return p.NodeExecutionID == g.exec && p.Status == "awaiting_human"
	})).Return(activity.OpenedGate{DecisionIntake: "update"}, nil).Once()
}

// expectGateOpenedForUpdateUnconfirmed stubs OpenGateForDecision answering without the marker --
// the gate must fall back to the signal path exactly as DefaultVersion does.
func (s *DAGExecutorTestSuite) expectGateOpenedForUpdateUnconfirmed(g gateRun) {
	s.env.OnActivity("OpenGateForDecision", mock.Anything, mock.MatchedBy(func(p activity.UpdateNodeExecStatusParams) bool {
		return p.NodeExecutionID == g.exec && p.Status == "awaiting_human"
	})).Return(activity.OpenedGate{DecisionIntake: ""}, nil).Once()
}

// expectClaim stubs ClaimGateDecision for g's node execution.
func (s *DAGExecutorTestSuite) expectClaim(g gateRun, resp apiclient.GateClaimResponse, err error) *testsuite.MockCallWrapper {
	return s.env.OnActivity("ClaimGateDecision", mock.Anything, mock.MatchedBy(func(p activity.ClaimGateDecisionParams) bool {
		return p.RunID == g.runID && p.NodeExecutionID == g.exec
	})).Return(resp, err).Once()
}

// updateCapture records a Workflow Update's outcome, for assertion after the workflow completes.
type updateCapture struct {
	mu          sync.Mutex
	rejected    error
	completed   bool
	completeErr error
	outcome     GateDecisionOutcome
}

func (c *updateCapture) callback() *testsuite.TestUpdateCallback {
	return &testsuite.TestUpdateCallback{
		OnReject: func(err error) {
			c.mu.Lock()
			defer c.mu.Unlock()
			c.rejected = err
		},
		OnComplete: func(success interface{}, err error) {
			c.mu.Lock()
			defer c.mu.Unlock()
			c.completed = true
			c.completeErr = err
			if o, ok := success.(GateDecisionOutcome); ok {
				c.outcome = o
			}
		},
	}
}

func (c *updateCapture) rejectedErr() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.rejected
}

func (c *updateCapture) isCompleted() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.completed
}

func (c *updateCapture) completeOutcome() (GateDecisionOutcome, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.outcome, c.completeErr
}

// sendGateDecisionUpdate schedules a gate-decision Workflow Update after the workflow starts,
// mirroring signalGate's RegisterDelayedCallback shape for the Update protocol.
func (s *DAGExecutorTestSuite) sendGateDecisionUpdate(after time.Duration, updateID string, update GateDecisionUpdate) *updateCapture {
	capture := &updateCapture{}
	s.env.RegisterDelayedCallback(func() {
		s.env.UpdateWorkflow(UpdateGateDecision, updateID, capture.callback(), update)
	}, after)
	return capture
}

// rejectionType extracts the typed ApplicationError's Type(), or "" if err isn't one.
func rejectionType(err error) string {
	appErr, ok := err.(*temporal.ApplicationError)
	if !ok {
		return ""
	}
	return appErr.Type()
}

// --- Validator refusals ---

func (s *DAGExecutorTestSuite) TestGateDecisionUpdate_UnknownGateIsRefused() {
	g := s.newGateRun(3600)
	s.gateDecisionVersion = workflow.Version(1)
	s.expectGateOpenedForUpdate(g)
	s.expectGateFailed(g, "human gate timed out")
	s.anyOtherStatusWrite()

	cap := s.sendGateDecisionUpdate(0, "upd-unknown", GateDecisionUpdate{
		NodeExecutionID: uuid.New().String(), Decision: "approved", AcceptBy: time.Now().Add(time.Hour),
	})

	s.env.SetTestTimeout(2 * time.Hour)
	s.runGate(g)

	s.assertCompleted()
	s.Equal(GateUnknownType, rejectionType(cap.rejectedErr()))
}

func (s *DAGExecutorTestSuite) TestGateDecisionUpdate_RegisteredBeforeFirstGateOpens() {
	g := s.newGateRun(3600)
	s.gateDecisionVersion = workflow.Version(1)
	s.expectGateOpenedForUpdate(g)
	s.expectGateFailed(g, "human gate timed out")
	s.anyOtherStatusWrite()

	// Sent at the very start, before the gate has had a chance to open and register itself --
	// if the handler weren't registered yet, this would be rejected as "unknown update", not
	// our own GateUnknown.
	cap := s.sendGateDecisionUpdate(0, "upd-early", GateDecisionUpdate{
		NodeExecutionID: g.exec.String(), Decision: "approved", AcceptBy: time.Now().Add(time.Hour),
	})

	s.env.SetTestTimeout(2 * time.Hour)
	s.runGate(g)

	s.assertCompleted()
	s.Equal(GateUnknownType, rejectionType(cap.rejectedErr()))
}

func (s *DAGExecutorTestSuite) TestGateDecisionUpdate_SignalPathGateIsRefusedNotWaiting() {
	g := s.newGateRun(3600)
	s.gateDecisionVersion = workflow.Version(1)
	s.expectGateOpenedForUpdateUnconfirmed(g)
	s.expectGateCompleted(g, "reviewer feedback", "{}")
	s.anyOtherStatusWrite()
	s.env.OnActivity("SetNodeDecision", mock.Anything, mock.Anything).Return(nil).Once()
	s.decisionReads(g, "approved")

	cap := s.sendGateDecisionUpdate(time.Second, "upd-no-intake", GateDecisionUpdate{
		NodeExecutionID: g.exec.String(), Decision: "approved", AcceptBy: time.Now().Add(time.Hour),
	})
	s.signalGate(g, time.Minute, "approved", "")

	s.runGate(g)

	s.assertCompleted()
	s.Equal(GateNotWaitingType, rejectionType(cap.rejectedErr()))
}

func (s *DAGExecutorTestSuite) TestGateDecisionUpdate_MidClaimHeldIsRefusedNotWaiting() {
	g := s.newGateRun(3600)
	s.gateDecisionVersion = workflow.Version(1)
	s.expectGateOpenedForUpdate(g)
	s.expectGateFailed(g, "human gate timed out")
	s.anyOtherStatusWrite()
	s.claimHeldCall.After(30 * time.Minute)

	// Fires while claimHeld() is still in flight, so gateState.waiting hasn't flipped true yet.
	cap := s.sendGateDecisionUpdate(time.Second, "upd-mid-claim", GateDecisionUpdate{
		NodeExecutionID: g.exec.String(), Decision: "approved", AcceptBy: time.Now().Add(time.Hour),
	})

	s.env.SetTestTimeout(2 * time.Hour)
	s.runGate(g)

	s.assertCompleted()
	s.Equal(GateNotWaitingType, rejectionType(cap.rejectedErr()))
}

func (s *DAGExecutorTestSuite) TestGateDecisionUpdate_ExpiredIsRefused() {
	g := s.newGateRun(3600)
	s.gateDecisionVersion = workflow.Version(1)
	s.expectGateOpenedForUpdate(g)
	s.expectGateFailed(g, "human gate timed out")
	s.anyOtherStatusWrite()

	cap := s.sendGateDecisionUpdate(time.Minute, "upd-expired", GateDecisionUpdate{
		NodeExecutionID: g.exec.String(), Decision: "approved", AcceptBy: time.Now(),
	})

	s.env.SetTestTimeout(2 * time.Hour)
	s.runGate(g)

	s.assertCompleted()
	s.Equal(GateDecisionExpiredType, rejectionType(cap.rejectedErr()))
}

func (s *DAGExecutorTestSuite) TestGateDecisionUpdate_AlreadyDecidedIsRefused() {
	g := s.newGateRun(3600)
	s.gateDecisionVersion = workflow.Version(1)
	s.expectGateOpenedForUpdate(g)
	s.expectGateCompleted(g, "done", "{}")
	s.anyOtherStatusWrite()

	result := "done"
	refs := "{}"
	s.expectClaim(g, apiclient.GateClaimResponse{Result: &result, AttachmentRefs: &refs}, nil).After(time.Minute)

	first := s.sendGateDecisionUpdate(time.Second, "upd-first", GateDecisionUpdate{
		NodeExecutionID: g.exec.String(), Decision: "approved", Feedback: "ok", AcceptBy: time.Now().Add(time.Hour),
	})
	// Arrives in a later workflow task, while the first claim is still in flight (decided==true).
	second := s.sendGateDecisionUpdate(30*time.Second, "upd-second", GateDecisionUpdate{
		NodeExecutionID: g.exec.String(), Decision: "approved", Feedback: "also ok", AcceptBy: time.Now().Add(time.Hour),
	})

	s.runGate(g)

	s.assertCompleted()
	s.Nil(first.rejectedErr())
	s.Equal(GateNotWaitingType, rejectionType(second.rejectedErr()))
}

// --- Happy paths ---

func (s *DAGExecutorTestSuite) TestGateDecisionUpdate_ApprovedRunsFinalizeWithClaimedApprovalID() {
	g := s.newGateRun(3600)
	s.gateDecisionVersion = workflow.Version(1)
	plan, merged := onePRPlan()

	s.expectGateOpenedForUpdate(g)
	s.expectGateCompleted(g, "done", `{"shot.png":"runs/x/shot.png"}`)
	s.anyOtherStatusWrite()
	approvalID := "s1"
	s.expectClaim(g, apiclient.GateClaimResponse{ApprovalID: &approvalID}, nil)
	s.expectPlan(g, "s1", plan)
	s.expectGitHubSteps(g, plan, activity.GateGitHubResult{
		Compares: []activity.GateCompareResult{{GitRepoID: plan.Compares[0].GitRepoID}},
		Merges:   []activity.GatePRResult{merged},
	})
	s.expectComplete(g, "s1", []activity.GatePRResult{merged}, activity.GateStepResult{
		Outcome: activity.GateStepCompleted, Result: "done", AttachmentRefs: `{"shot.png":"runs/x/shot.png"}`,
	})

	cap := s.sendGateDecisionUpdate(time.Second, "upd-approve", GateDecisionUpdate{
		NodeExecutionID: g.exec.String(), Decision: "approved", Feedback: "ship it", AcceptBy: time.Now().Add(time.Hour),
	})

	s.runGate(g)

	s.assertCompleted()
	s.Nil(cap.rejectedErr())
	s.True(cap.isCompleted())
	outcome, completeErr := cap.completeOutcome()
	s.NoError(completeErr)
	s.Require().NotNil(outcome.ApprovalID)
	s.Equal(approvalID, *outcome.ApprovalID)
	s.env.AssertActivityNotCalled(s.T(), "SetNodeDecision", mock.Anything, mock.Anything)
}

func (s *DAGExecutorTestSuite) TestGateDecisionUpdate_FinalDecisionSkipsSetNodeDecision() {
	g := s.newGateRun(3600)
	s.gateDecisionVersion = workflow.Version(1)

	s.expectGateOpenedForUpdate(g)
	s.expectGateCompleted(g, "rejected: needs more work", "{}")
	s.anyOtherStatusWrite()

	result := "rejected: needs more work"
	refs := "{}"
	s.expectClaim(g, apiclient.GateClaimResponse{Result: &result, AttachmentRefs: &refs}, nil)

	cap := s.sendGateDecisionUpdate(time.Second, "upd-final", GateDecisionUpdate{
		NodeExecutionID: g.exec.String(), Decision: "rejected", Feedback: "needs more work", AcceptBy: time.Now().Add(time.Hour),
	})

	s.runGate(g)

	s.assertCompleted()
	s.True(cap.isCompleted())
	s.env.AssertActivityNotCalled(s.T(), "SetNodeDecision", mock.Anything, mock.Anything)
	s.env.AssertActivityNotCalled(s.T(), "PlanGateFinalize", mock.Anything, mock.Anything)
}

// TestGateDecisionUpdate_TimerFiresWhileClaimInFlightDoesNotTimeOut proves a timer firing after
// the gate is decided, but before the claim lands, does not time the node out: the claim's own
// (longer) retry budget is what eventually ends the wait.
func (s *DAGExecutorTestSuite) TestGateDecisionUpdate_TimerFiresWhileClaimInFlightDoesNotTimeOut() {
	g := s.newGateRun(60) // short node timeout, well inside the claim's delay below
	s.gateDecisionVersion = workflow.Version(1)

	s.expectGateOpenedForUpdate(g)
	s.expectGateCompleted(g, "done", "{}")
	s.anyOtherStatusWrite()

	result := "done"
	refs := "{}"
	s.expectClaim(g, apiclient.GateClaimResponse{Result: &result, AttachmentRefs: &refs}, nil).After(5 * time.Minute)

	cap := s.sendGateDecisionUpdate(time.Second, "upd-slow-claim", GateDecisionUpdate{
		NodeExecutionID: g.exec.String(), Decision: "approved", Feedback: "ok", AcceptBy: time.Now().Add(time.Hour),
	})

	s.env.SetTestTimeout(time.Hour)
	s.runGate(g)

	s.assertCompleted()
	s.True(cap.isCompleted())
	s.env.AssertActivityNotCalled(s.T(), "SetNodeDecision", mock.Anything, mock.Anything)
}

// TestGateDecisionUpdate_RefusedApprovalAcceptsAFreshUpdate: finalize refuses the approval, and
// the gate -- still registered, no longer decided -- accepts a second update afterward.
func (s *DAGExecutorTestSuite) TestGateDecisionUpdate_RefusedApprovalAcceptsAFreshUpdate() {
	g := s.newGateRun(3600)
	s.gateDecisionVersion = workflow.Version(1)
	plan, _ := onePRPlan()

	s.expectGateOpenedForUpdate(g)
	s.expectGateCompleted(g, "done", "{}")
	s.anyOtherStatusWrite()

	firstApproval, secondApproval := "s1", "s2"
	s.expectClaim(g, apiclient.GateClaimResponse{ApprovalID: &firstApproval}, nil)
	s.expectPlan(g, firstApproval, plan)
	s.env.OnActivity("RunGateGitHubSteps", mock.Anything, mock.Anything).
		Return(activity.GateGitHubResult{Refused: "main moved on"}, nil).Once()
	s.expectRefuse(g, firstApproval, func(r string) bool { return r == "main moved on" }, nil)

	result := "done"
	refs := "{}"
	s.expectClaim(g, apiclient.GateClaimResponse{ApprovalID: &secondApproval}, nil)
	s.expectPlan(g, secondApproval, activity.GatePlan{Outcome: activity.GatePlanProceed})
	s.env.OnActivity("CompleteGateFinalize", mock.Anything, mock.MatchedBy(func(p activity.GateCompleteParams) bool {
		return p.ApprovalID == secondApproval
	})).Return(activity.GateStepResult{Outcome: activity.GateStepCompleted, Result: result, AttachmentRefs: refs}, nil).Once()

	first := s.sendGateDecisionUpdate(time.Second, "upd-refused-1", GateDecisionUpdate{
		NodeExecutionID: g.exec.String(), Decision: "approved", Feedback: "ship it", AcceptBy: time.Now().Add(time.Hour),
	})
	second := s.sendGateDecisionUpdate(time.Minute, "upd-refused-2", GateDecisionUpdate{
		NodeExecutionID: g.exec.String(), Decision: "approved", Feedback: "try again", AcceptBy: time.Now().Add(time.Hour),
	})

	s.runGate(g)

	s.assertCompleted()
	s.Nil(first.rejectedErr())
	s.Nil(second.rejectedErr())
	s.True(second.isCompleted())
}

// TestGateDecisionUpdate_ClaimExhaustsRetriesFailsTheNodeAndTheUpdate: a claim that cannot finish
// fails the node, like every other exhausted gate step, and the update that triggered it
// completes with that same failure.
func (s *DAGExecutorTestSuite) TestGateDecisionUpdate_ClaimExhaustsRetriesFailsTheNodeAndTheUpdate() {
	g := s.newGateRun(3600)
	s.gateDecisionVersion = workflow.Version(1)

	s.expectGateOpenedForUpdate(g)
	s.expectGateFailed(g, "claim gate decision")
	s.anyOtherStatusWrite()
	s.env.OnActivity("ClaimGateDecision", mock.Anything, mock.Anything).
		Return(apiclient.GateClaimResponse{}, fmt.Errorf("api unreachable"))

	cap := s.sendGateDecisionUpdate(time.Second, "upd-claim-fails", GateDecisionUpdate{
		NodeExecutionID: g.exec.String(), Decision: "approved", Feedback: "ok", AcceptBy: time.Now().Add(time.Hour),
	})

	s.runGate(g)

	s.assertCompleted()
	s.True(cap.isCompleted())
	_, completeErr := cap.completeOutcome()
	s.Error(completeErr)
}

// TestGateDecisionUpdate_CancelDuringClaimAbandons mirrors
// TestHumanGateCancelledWorkflowAbandonsFinalize for the Update path: cancelling the run while
// the claim is in flight ends the gate's wait without sending a completion.
func (s *DAGExecutorTestSuite) TestGateDecisionUpdate_CancelDuringClaimAbandons() {
	g := s.newGateRun(3600)
	s.gateDecisionVersion = workflow.Version(1)

	s.expectGateOpenedForUpdate(g)
	s.anyOtherStatusWrite()

	s.env.OnActivity("ClaimGateDecision", mock.Anything, mock.Anything).
		Return(apiclient.GateClaimResponse{}, nil).After(time.Hour)
	s.env.RegisterDelayedCallback(func() { s.env.SignalWorkflow(SignalCancel, nil) }, time.Minute)

	s.sendGateDecisionUpdate(time.Second, "upd-cancel", GateDecisionUpdate{
		NodeExecutionID: g.exec.String(), Decision: "approved", Feedback: "ok", AcceptBy: time.Now().Add(time.Hour),
	})

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNotCalled(s.T(), "RefuseGateApproval", mock.Anything, mock.Anything)
	s.env.AssertActivityNotCalled(s.T(), "CompleteGateFinalize", mock.Anything, mock.Anything)
}

// TestGateDecisionUpdate_SecondGateInTheSameRunAlsoTakesTheUpdatePath: a run with two
// sequential human gates takes the Update path consistently for both. (Temporal's own GetVersion
// caches the version decision per changeID for the life of a run -- see this file's package
// comment -- but that caching is bypassed entirely by a mocked GetVersion, which the test
// environment re-invokes on every call rather than consulting its cache; it cannot be observed
// through OnGetVersion, so this test only proves per-gate correctness, not the SDK's own caching.)
func (s *DAGExecutorTestSuite) TestGateDecisionUpdate_SecondGateInTheSameRunAlsoTakesTheUpdatePath() {
	nodeA, nodeB := uuid.New(), uuid.New()
	execA, execB := uuid.New(), uuid.New()
	runID := s.dagRunID()

	snapshot := `{
		"nodes": [
			{"templateNodeId": "` + nodeA.String() + `", "label": "first", "executorType": "human", "timeoutSeconds": 3600, "isEntrypoint": true},
			{"templateNodeId": "` + nodeB.String() + `", "label": "second", "executorType": "human", "timeoutSeconds": 3600}
		],
		"edges": [{"sourceNodeId": "` + nodeA.String() + `", "targetNodeId": "` + nodeB.String() + `"}]
	}`

	s.env.OnActivity("UpdateWorkflowRunStatus", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("GetGraphRuntime", mock.Anything, runID).Return(snapshot, nil)
	s.env.OnActivity("WriteExecutionLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("InitRunLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("AppendRunLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("SetTraversedEdges", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("CleanupRunBranches", mock.Anything, mock.Anything).Return(activity.BranchCleanupResult{}, nil).Maybe()
	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("GetNodeDecision", mock.Anything, mock.Anything).Return("no_decision", nil).Maybe()

	s.env.OnActivity("CreateNodeExecution", mock.Anything, mock.MatchedBy(func(p activity.CreateNodeExecParams) bool {
		return p.TemplateNodeID == nodeA
	})).Return(execA, nil).Once()
	s.env.OnActivity("CreateNodeExecution", mock.Anything, mock.MatchedBy(func(p activity.CreateNodeExecParams) bool {
		return p.TemplateNodeID == nodeB
	})).Return(execB, nil).Once()

	s.gateDecisionVersion = workflow.Version(1)
	var openedA, openedB bool
	result, refs := "done", "{}"
	s.env.OnActivity("OpenGateForDecision", mock.Anything, mock.MatchedBy(func(p activity.UpdateNodeExecStatusParams) bool {
		return p.NodeExecutionID == execA
	})).Run(func(mock.Arguments) { openedA = true }).
		Return(activity.OpenedGate{DecisionIntake: "update"}, nil).Once()
	s.env.OnActivity("OpenGateForDecision", mock.Anything, mock.MatchedBy(func(p activity.UpdateNodeExecStatusParams) bool {
		return p.NodeExecutionID == execB
	})).Run(func(mock.Arguments) { openedB = true }).
		Return(activity.OpenedGate{DecisionIntake: "update"}, nil).Once()
	s.env.OnActivity("ClaimGateDecision", mock.Anything, mock.MatchedBy(func(p activity.ClaimGateDecisionParams) bool {
		return p.NodeExecutionID == execA
	})).Return(apiclient.GateClaimResponse{Result: &result, AttachmentRefs: &refs}, nil).Once()
	s.env.OnActivity("ClaimGateDecision", mock.Anything, mock.MatchedBy(func(p activity.ClaimGateDecisionParams) bool {
		return p.NodeExecutionID == execB
	})).Return(apiclient.GateClaimResponse{Result: &result, AttachmentRefs: &refs}, nil).Once()

	s.env.RegisterDelayedCallback(func() {
		s.env.UpdateWorkflow(UpdateGateDecision, "upd-a", &testsuite.TestUpdateCallback{}, GateDecisionUpdate{
			NodeExecutionID: execA.String(), Decision: "approved", AcceptBy: time.Now().Add(time.Hour),
		})
	}, time.Second)
	s.env.RegisterDelayedCallback(func() {
		s.env.UpdateWorkflow(UpdateGateDecision, "upd-b", &testsuite.TestUpdateCallback{}, GateDecisionUpdate{
			NodeExecutionID: execB.String(), Decision: "approved", AcceptBy: time.Now().Add(time.Hour),
		})
	}, time.Minute)

	s.env.ExecuteWorkflow(DAGExecutorWorkflow, DAGExecutorParams{
		RunID: runID, GraphVersion: 1, WorkerTaskQueue: testWorkerQueue,
	})

	s.True(s.env.IsWorkflowCompleted())
	s.NoError(s.env.GetWorkflowError())
	s.True(openedA, "gate A must have opened for update intake")
	s.True(openedB, "gate B must also have opened for update intake")
}
