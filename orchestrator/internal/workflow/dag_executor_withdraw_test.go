package workflow

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/mock"
	"go.temporal.io/sdk/temporal"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/activity"
)

// aiSupervisor adds the template's routing hub as an AI node; json() gives it its generated edges.
func (g *graphSpec) aiSupervisor() uuid.UUID {
	g.hub = uuid.New()
	g.nodes = append(g.nodes, fmt.Sprintf(
		`{"templateNodeId": "%s", "label": "supervisor", "executorType": "ai", "timeoutSeconds": 3600, "configOverrides": {"routing_hub": true}}`, g.hub))
	return g.hub
}

// escalationThenRevision is start → a → {c, r}, c → j and r → j on approve, r sending a back on revise.
// c escalates at once and r revises once its hold ends, so a's second pass reaches c while the
// Supervisor has not decided c's escalation.
type escalationThenRevision struct {
	runID, start, a, c, r, j, d, hub uuid.UUID
	g                                *graphSpec
	rows                             *nodeRows
}

func (s *DAGExecutorTestSuite) newEscalationThenRevision(aiHub bool) *escalationThenRevision {
	g := &graphSpec{}
	e := &escalationThenRevision{runID: s.dagRunID(), g: g}
	e.start = g.node("start", entrypoint)
	e.a = g.node("a", "")
	e.c = g.node("c", "")
	e.r = g.node("r", "")
	e.j = g.node("j", "")
	if aiHub {
		e.hub = g.aiSupervisor()
	} else {
		e.hub = g.supervisor()
	}
	g.edge(e.start, e.a)
	g.edge(e.a, e.c)
	g.edge(e.a, e.r)
	g.edge(e.c, e.j)
	g.edgeOn(e.r, e.j, "approve")
	g.sendBack(e.r, e.a, "revise")
	return e
}

// withD adds d → j, fed by from, escalating on its first pass.
func (e *escalationThenRevision) withD(from uuid.UUID) {
	e.d = e.g.node("d", "")
	e.g.edge(from, e.d)
	e.g.edge(e.d, e.j)
}

// stub fakes the run's rows; it follows any expectation that must precede fakeNodeRows' catch-alls.
func (e *escalationThenRevision) stub(s *DAGExecutorTestSuite, held map[uuid.UUID]time.Duration) {
	e.rows = s.fakeNodeRows(e.runID, e.g.json(), held)
	e.rows.decisions[rowKey{e.c, 1}] = "escalate"
	e.rows.decisions[rowKey{e.r, 1}] = "revise"
	e.rows.decisions[rowKey{e.r, 2}] = "approve"
	if e.d != uuid.Nil {
		e.rows.decisions[rowKey{e.d, 1}] = "escalate"
	}
}

const withdrawnByA = "warn: Withdrawn: c, whose escalation this pass answered, runs again on newer input from a; " +
	"no escalation is left to answer"

// TestEscalationWhoseNodeRunsAgainWithdrawsTheSupervisor: c escalates, then runs again on a's newer output
// before the Supervisor decides. The Supervisor's pass answers no escalation any more, so it is
// invalidated and stops waiting: a route sent to it afterwards is never received. j runs once, and the
// run completes without the Supervisor deciding.
func (s *DAGExecutorTestSuite) TestEscalationWhoseNodeRunsAgainWithdrawsTheSupervisor() {
	e := s.newEscalationThenRevision(false)
	e.stub(s, map[uuid.UUID]time.Duration{e.r: time.Minute})
	// Never received, so the SDK logs "WARN Workflow has unhandled signals" for it: expected.
	s.routeAt(e.rows, e.hub, 1, "route:c", 90*time.Second)

	s.runDAG(e.runID)

	hub1 := e.rows.row(e.hub, 1)
	s.Equal([]string{"awaiting_human", "invalidated"}, e.rows.statusesOf(hub1))
	s.Contains(e.rows.logsOf(hub1), withdrawnByA)
	s.Equal([]int{1}, e.rows.createAttempts(e.hub))
	s.Empty(e.rows.writtenDecisions(), "the withdrawn pass no longer waits for a decision")
	s.Empty(e.rows.decisionReadsOf(e.hub))
	s.Equal([]int{1, 2}, e.rows.createAttempts(e.c))
	s.Equal([]uuid.UUID{e.rows.row(e.j, 1)}, e.rows.ranWith(e.j), "j runs once")
	s.Equal("completed", e.rows.finalRunStatus())
}

// TestWithdrawnAISupervisorHasItsWorkloadDeleted: an AI Supervisor still runs when c runs again. Its
// pass is invalidated and its workload deleted; its agent step returning later routes nowhere.
func (s *DAGExecutorTestSuite) TestWithdrawnAISupervisorHasItsWorkloadDeleted() {
	e := s.newEscalationThenRevision(true)
	e.stub(s, map[uuid.UUID]time.Duration{e.r: time.Minute, e.hub: 90 * time.Second})

	s.runDAG(e.runID)

	hub1 := e.rows.row(e.hub, 1)
	s.Equal([]string{"invalidated"}, e.rows.statusesOf(hub1))
	s.Equal([]uuid.UUID{hub1}, e.rows.deletedJobs(), "the withdrawn pass's workload is deleted")
	s.Contains(e.rows.logsOf(hub1), withdrawnByA)
	s.Equal([]uuid.UUID{hub1}, e.rows.ranWith(e.hub), "its agent step returns while the run goes on")
	s.Empty(e.rows.decisionReadsOf(e.hub), "its late return routes nowhere")
	s.Equal([]uuid.UUID{e.rows.row(e.j, 1)}, e.rows.ranWith(e.j), "j runs once")
	s.Equal("completed", e.rows.finalRunStatus())
}

// TestTimedOutSupervisorIsWithdrawnWhenItsEscalationIsSuperseded: the Supervisor's request times out an
// hour in, while r still runs. Two hours in, c runs again, and the failed pass answers no escalation
// any more; it is withdrawn, so the run completes instead of awaiting the Supervisor's retry.
func (s *DAGExecutorTestSuite) TestTimedOutSupervisorIsWithdrawnWhenItsEscalationIsSuperseded() {
	e := s.newEscalationThenRevision(false)
	e.stub(s, map[uuid.UUID]time.Duration{e.r: 2 * time.Hour})

	s.runDAG(e.runID)

	hub1 := e.rows.row(e.hub, 1)
	s.Equal([]string{"awaiting_human", "failed", "invalidated"}, e.rows.statusesOf(hub1))
	s.Equal([]string{"human gate timed out after 3600s"}, e.rows.failures(hub1))
	s.Contains(e.rows.logsOf(hub1), withdrawnByA)
	s.Equal([]uuid.UUID{e.rows.row(e.j, 1)}, e.rows.ranWith(e.j), "j runs once")
	s.Equal("completed", e.rows.finalRunStatus())
}

// TestDecisionReceivedWhileTheSupervisorIsWithdrawnIsDropped: the Supervisor's route on c is received 50
// seconds in, and persisting it takes until 1m20s. c runs again at one minute, withdrawing the pass, so
// the persist meets an invalidated pass, and the route never runs c a third time.
func (s *DAGExecutorTestSuite) TestDecisionReceivedWhileTheSupervisorIsWithdrawnIsDropped() {
	e := s.newEscalationThenRevision(false)
	var attempted []uuid.UUID
	// Registered before fakeNodeRows' catch-alls: testify takes the first matching expectation.
	s.env.OnActivity("SetNodeDecision", mock.Anything, mock.MatchedBy(func(p activity.SetNodeDecisionParams) bool {
		return p.NodeExecutionID == e.rows.row(e.hub, 1)
	})).After(30 * time.Second).Return(func(ctx context.Context, p activity.SetNodeDecisionParams) error {
		attempted = append(attempted, p.NodeExecutionID)
		// The API refuses a decision on an invalidated pass with 409; the SDK logs it as "ERROR Activity error".
		if slices.Contains(e.rows.statusesOf(p.NodeExecutionID), "invalidated") {
			return temporal.NewNonRetryableApplicationError(
				"was replaced by newer work; its decision is not recorded", "Conflict", nil)
		}
		return e.rows.setDecision(ctx, p)
	}).Once()
	e.stub(s, map[uuid.UUID]time.Duration{e.r: time.Minute})
	s.routeAt(e.rows, e.hub, 1, "route:c", 50*time.Second)

	s.runDAG(e.runID)

	hub1 := e.rows.row(e.hub, 1)
	s.Equal([]uuid.UUID{hub1}, attempted, "the decision was received and its persist in flight")
	s.Empty(e.rows.writtenDecisions(), "the decision is not recorded")
	s.Equal([]string{"awaiting_human", "invalidated"}, e.rows.statusesOf(hub1))
	s.Empty(e.rows.decisionReadsOf(e.hub), "the pass's completion is dropped")
	s.Equal([]int{1, 2}, e.rows.createAttempts(e.c), "the route never runs c again")
	s.Equal("completed", e.rows.finalRunStatus())
}

// TestRefusedCreateAfterASupersedingActivationStillWithdraws: a's second pass runs c again, then its
// create for r is refused. a fails there, retryable by its operator, but c's new pass exists, so the
// Supervisor's pass is withdrawn on that path too.
func (s *DAGExecutorTestSuite) TestRefusedCreateAfterASupersedingActivationStillWithdraws() {
	e := s.newEscalationThenRevision(false)
	e.stub(s, map[uuid.UUID]time.Duration{e.r: time.Minute})
	// The refusal makes the SDK log "ERROR Activity error" for the create: expected.
	e.rows.refuse = func(p activity.CreateNodeExecParams) error {
		if p.TemplateNodeID == e.r && p.Iteration == 2 {
			return temporal.NewNonRetryableApplicationError("organization quota exceeded", "QUOTA_EXCEEDED", nil)
		}
		return nil
	}

	s.runDAG(e.runID)

	hub1 := e.rows.row(e.hub, 1)
	failures := e.rows.failures(e.rows.row(e.a, 2))
	s.Require().Len(failures, 1)
	s.True(strings.HasPrefix(failures[0], "failed to activate r: "), failures[0])
	s.Equal([]int{1, 2}, e.rows.createAttempts(e.c), "c's new pass was created before the refusal")
	s.Equal([]string{"awaiting_human", "invalidated"}, e.rows.statusesOf(hub1))
	s.Contains(e.rows.logsOf(hub1), withdrawnByA)
}

// TestRefusedCreateOfTheEscalatedNodeLeavesItsEscalationStanding: a's second pass cannot create c's new
// pass. c has not run again, so its escalation stands and the Supervisor's pass stays open.
func (s *DAGExecutorTestSuite) TestRefusedCreateOfTheEscalatedNodeLeavesItsEscalationStanding() {
	e := s.newEscalationThenRevision(false)
	e.stub(s, map[uuid.UUID]time.Duration{e.r: time.Minute})
	// The refusal makes the SDK log "ERROR Activity error" for the create: expected.
	e.rows.refuse = func(p activity.CreateNodeExecParams) error {
		if p.TemplateNodeID == e.c && p.Iteration == 2 {
			return temporal.NewNonRetryableApplicationError("organization quota exceeded", "QUOTA_EXCEEDED", nil)
		}
		return nil
	}
	s.routeAt(e.rows, e.hub, 1, "route:j", 5*time.Minute)

	s.runDAG(e.runID)

	hub1 := e.rows.row(e.hub, 1)
	failures := e.rows.failures(e.rows.row(e.a, 2))
	s.Require().Len(failures, 1)
	s.True(strings.HasPrefix(failures[0], "failed to activate c: "), failures[0])
	s.Equal([]string{"awaiting_human", "completed"}, e.rows.statusesOf(hub1), "the request stays open and is decided")
	for _, line := range e.rows.logsOf(hub1) {
		s.NotContains(line, "withdrawn")
		s.NotContains(line, "Withdrawn")
	}
}

// TestOneCompletionSupersedingTwoEscalationsWithdrawsTheSupervisor: c and d, both fed by a, escalate
// into one Supervisor pass, d's replacing the pass c's opened. a's second pass runs both again, and the
// pass answers neither any more, so it is withdrawn, naming both.
func (s *DAGExecutorTestSuite) TestOneCompletionSupersedingTwoEscalationsWithdrawsTheSupervisor() {
	e := s.newEscalationThenRevision(false)
	e.withD(e.a)
	e.stub(s, map[uuid.UUID]time.Duration{e.r: time.Minute})

	s.runDAG(e.runID)

	hub2 := e.rows.row(e.hub, 2)
	s.Equal([]int{1, 2}, e.rows.createAttempts(e.hub), "the second escalation replaced the first pass")
	s.Equal([]string{"awaiting_human", "invalidated"}, e.rows.statusesOf(hub2))
	s.Contains(e.rows.logsOf(hub2), "warn: Withdrawn: c and d, whose escalations this pass answered, run again "+
		"on newer input from a; no escalation is left to answer")
	s.Equal([]int{1, 2}, e.rows.createAttempts(e.c))
	s.Equal([]int{1, 2}, e.rows.createAttempts(e.d))
	s.Equal([]uuid.UUID{e.rows.row(e.j, 1)}, e.rows.ranWith(e.j), "j runs once")
	s.Equal("completed", e.rows.finalRunStatus())
}

// TestPartialWithdrawalKeepsTheSupervisorOpenForTheEscalationLeft: c and then d escalate into one
// Supervisor pass, and c runs again on newer input. c's escalation is withdrawn but d's stands, so the
// pass stays open and its route to d is applied; j waits for d's routed pass and runs once.
func (s *DAGExecutorTestSuite) TestPartialWithdrawalKeepsTheSupervisorOpenForTheEscalationLeft() {
	e := s.newEscalationThenRevision(false)
	e.withD(e.start)
	e.stub(s, map[uuid.UUID]time.Duration{e.r: time.Minute, e.d: 10 * time.Second})
	s.routeAt(e.rows, e.hub, 2, "route:d", 5*time.Minute)

	s.runDAG(e.runID)

	hub2 := e.rows.row(e.hub, 2)
	s.Equal([]int{1, 2}, e.rows.createAttempts(e.hub), "d's escalation replaced the pass c's opened")
	s.Equal([]string{"awaiting_human", "completed"}, e.rows.statusesOf(hub2), "the request stays open")
	s.Contains(e.rows.logsOf(hub2), "warn: Escalation from c withdrawn: it runs again on newer input from a")
	s.Equal([]uuid.UUID{hub2}, e.rows.decisionReadsOf(e.hub))
	s.Equal([]int{1, 2}, e.rows.createAttempts(e.d), "the route runs d again")
	s.Equal([]uuid.UUID{e.rows.row(e.j, 1)}, e.rows.ranWith(e.j), "j runs once")
	order := e.rows.finishOrder()
	s.Less(lastIndexOf(order, e.d), indexOf(order, e.j), "j waits for d's routed pass")
	s.Equal("completed", e.rows.finalRunStatus())
}

// approvalEnd is how a stubbed approval's finalize ends, after its half-hour merge step.
type approvalEnd int

const (
	approvalCompletes approvalEnd = iota
	approvalRefused
	approvalFails
)

// stubSupervisorApproval stubs the finalize of an approval whose merge step runs for half an hour, then ends as end
// says. A failed end makes the SDK log "ERROR Activity error" for the completion: expected.
func (s *DAGExecutorTestSuite) stubSupervisorApproval(end approvalEnd) {
	pr := activity.GatePR{RowID: uuid.New(), OwnerRepo: "acme/app", Number: 7, Label: "app", DefaultBranch: "main"}
	s.env.OnActivity("PlanGateFinalize", mock.Anything, mock.Anything).
		Return(activity.GatePlan{Outcome: activity.GatePlanProceed, PRs: []activity.GatePR{pr}, MergeMethod: "squash"}, nil).Once()
	merged := activity.GateGitHubResult{}
	if end == approvalRefused {
		merged.Refused = "a check failed"
	}
	s.env.OnActivity("RunGateGitHubSteps", mock.Anything, mock.Anything).After(30*time.Minute).Return(merged, nil).Once()
	switch end {
	case approvalRefused:
		s.env.OnActivity("RefuseGateApproval", mock.Anything, mock.Anything).Return(nil).Once()
	case approvalFails:
		s.env.OnActivity("CompleteGateFinalize", mock.Anything, mock.Anything).Return(activity.GateStepResult{},
			temporal.NewNonRetryableApplicationError("the roadmap could not be written", "CompleteFailed", nil)).Once()
	default:
		s.env.OnActivity("CompleteGateFinalize", mock.Anything, mock.Anything).
			Return(activity.GateStepResult{Outcome: activity.GateStepCompleted, AttachmentRefs: "{}"}, nil).Once()
	}
}

// approveAt approves decision on the Supervisor's pass iteration at, as a reviewer's approval does.
func (s *DAGExecutorTestSuite) approveAt(e *escalationThenRevision, iteration int, decision string, at time.Duration) {
	s.env.RegisterDelayedCallback(func() {
		exec := e.rows.row(e.hub, iteration)
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+exec.String(),
			HumanDecisionSignal{NodeExecutionID: exec.String(), Decision: decision, ApprovalID: "a1"})
	}, at)
}

const (
	standsWhileApplied = "warn: c runs again on newer input from a; the decision being applied stands"
	partialByA         = "warn: Escalation from c withdrawn: it runs again on newer input from a"
)

// TestSupervisorWhoseApprovalIsAppliedIsNotWithdrawn: the Supervisor's route on c is approved 50 seconds
// in, and its merge step runs for half an hour. c runs again at one minute, which leaves the pass
// answering nothing, but its approval is being applied: it stands, and its route runs c again.
func (s *DAGExecutorTestSuite) TestSupervisorWhoseApprovalIsAppliedIsNotWithdrawn() {
	e := s.newEscalationThenRevision(false)
	s.stubSupervisorApproval(approvalCompletes)
	e.stub(s, map[uuid.UUID]time.Duration{e.r: time.Minute})
	e.rows.decisions[rowKey{e.hub, 1}] = "route:c"
	s.approveAt(e, 1, "route:c", 50*time.Second)

	s.runDAG(e.runID)

	hub1 := e.rows.row(e.hub, 1)
	s.Equal([]string{"awaiting_human", "completed"}, e.rows.statusesOf(hub1), "never invalidated")
	s.Contains(e.rows.logsOf(hub1), standsWhileApplied)
	s.Equal([]uuid.UUID{hub1}, e.rows.decisionReadsOf(e.hub))
	s.Equal([]int{1, 2, 3}, e.rows.createAttempts(e.c), "the approved route runs c again")
	s.Len(e.rows.ranWith(e.j), 2,
		"a pass whose approval is being applied is never withdrawn, so its route on a superseded escalation runs j again")
	s.Equal("completed", e.rows.finalRunStatus())
}

// TestRefusedApprovalWithdrawsTheSupervisorItKept: as above, but the merge step is refused. Waiting again,
// the pass answers no escalation that still stands, so it is withdrawn, and the run completes without it.
func (s *DAGExecutorTestSuite) TestRefusedApprovalWithdrawsTheSupervisorItKept() {
	e := s.newEscalationThenRevision(false)
	s.stubSupervisorApproval(approvalRefused)
	e.stub(s, map[uuid.UUID]time.Duration{e.r: time.Minute})
	s.approveAt(e, 1, "route:c", 50*time.Second)

	s.runDAG(e.runID)

	s.assertKeptThenWithdrawn(e, []string{"awaiting_human", "invalidated"})
}

// TestRefusedHeldApprovalWithdrawsTheSupervisorItKept: as above, with the approval held for the Supervisor's
// pass and claimed as its gate opens, the other point where a refused approval leaves the gate waiting again.
func (s *DAGExecutorTestSuite) TestRefusedHeldApprovalWithdrawsTheSupervisorItKept() {
	e := s.newEscalationThenRevision(false)
	s.heldApproval = "a1"
	s.stubSupervisorApproval(approvalRefused)
	e.stub(s, map[uuid.UUID]time.Duration{e.r: time.Minute})

	s.runDAG(e.runID)

	s.assertKeptThenWithdrawn(e, []string{"awaiting_human", "invalidated"})
}

// TestFailedFinalizeWithdrawsTheSupervisorItKept: as above, but completing the approval fails, which fails the
// Supervisor's pass. It answers no escalation that still stands, so it is withdrawn instead of awaiting a retry.
func (s *DAGExecutorTestSuite) TestFailedFinalizeWithdrawsTheSupervisorItKept() {
	e := s.newEscalationThenRevision(false)
	s.stubSupervisorApproval(approvalFails)
	e.stub(s, map[uuid.UUID]time.Duration{e.r: time.Minute})
	s.approveAt(e, 1, "route:c", 50*time.Second)

	s.runDAG(e.runID)

	failures := e.rows.failures(e.rows.row(e.hub, 1))
	s.Require().Len(failures, 1)
	s.True(strings.HasPrefix(failures[0], "finalize approval: "), failures[0])
	s.assertKeptThenWithdrawn(e, []string{"awaiting_human", "failed", "invalidated"})
}

// assertKeptThenWithdrawn: the Supervisor's first pass stood while c ran again, its approval being applied; it was
// withdrawn later with the same line a withdrawal at the time writes, routed nowhere, and the run completed without it.
func (s *DAGExecutorTestSuite) assertKeptThenWithdrawn(e *escalationThenRevision, statuses []string) {
	hub1 := e.rows.row(e.hub, 1)
	s.Equal(statuses, e.rows.statusesOf(hub1))
	s.Contains(e.rows.logsOf(hub1), standsWhileApplied)
	s.Contains(e.rows.logsOf(hub1), withdrawnByA)
	s.Empty(e.rows.decisionReadsOf(e.hub))
	s.Equal([]int{1, 2}, e.rows.createAttempts(e.c))
	s.Equal([]uuid.UUID{e.rows.row(e.j, 1)}, e.rows.ranWith(e.j), "j runs once")
	s.Equal("completed", e.rows.finalRunStatus())
}

// TestRefusedApprovalLeavesTheSupervisorOpenForTheEscalationLeft: as above, with d's escalation still
// standing when the approval is refused. c's is withdrawn, the pass stays open, and its route to d applies.
func (s *DAGExecutorTestSuite) TestRefusedApprovalLeavesTheSupervisorOpenForTheEscalationLeft() {
	e := s.newEscalationThenRevision(false)
	e.withD(e.start)
	s.stubSupervisorApproval(approvalRefused)
	e.stub(s, map[uuid.UUID]time.Duration{e.r: time.Minute, e.d: 10 * time.Second})
	s.approveAt(e, 2, "route:c", 50*time.Second)
	s.routeAt(e.rows, e.hub, 2, "route:d", 40*time.Minute)

	s.runDAG(e.runID)

	hub2 := e.rows.row(e.hub, 2)
	s.Equal([]string{"awaiting_human", "completed"}, e.rows.statusesOf(hub2), "the request stays open")
	s.Contains(e.rows.logsOf(hub2), standsWhileApplied)
	s.Contains(e.rows.logsOf(hub2), partialByA)
	s.Equal([]uuid.UUID{hub2}, e.rows.decisionReadsOf(e.hub))
	s.Equal([]int{1, 2}, e.rows.createAttempts(e.d), "the route runs d again")
	s.Equal([]uuid.UUID{e.rows.row(e.j, 1)}, e.rows.ranWith(e.j), "j runs once")
	s.Equal("completed", e.rows.finalRunStatus())
}

// TestFailedFinalizeKeepsTheFailureForTheEscalationLeft: completing the approval fails while d's escalation
// still stands. c's is withdrawn, and the failed pass is left for its retry, as any failed Supervisor is.
func (s *DAGExecutorTestSuite) TestFailedFinalizeKeepsTheFailureForTheEscalationLeft() {
	e := s.newEscalationThenRevision(false)
	e.withD(e.start)
	s.stubSupervisorApproval(approvalFails)
	e.stub(s, map[uuid.UUID]time.Duration{e.r: time.Minute, e.d: 10 * time.Second})
	s.approveAt(e, 2, "route:c", 50*time.Second)

	s.runDAG(e.runID)

	hub2 := e.rows.row(e.hub, 2)
	s.Equal([]string{"awaiting_human", "failed"}, e.rows.statusesOf(hub2), "the failure stands")
	s.Contains(e.rows.logsOf(hub2), standsWhileApplied)
	s.Contains(e.rows.logsOf(hub2), partialByA)
	s.Equal("failed", e.rows.finalRunStatus())
}

// TestWithdrawalWordsNameEachNodeAndSenderOnceInOrder: a single supersession reads exactly as the record's lines;
// several name each node and each sender once, in the order they came, with the number the nodes take.
func TestWithdrawalWordsNameEachNodeAndSenderOnceInOrder(t *testing.T) {
	cases := []struct {
		superseded            []supersession
		stands, partial, full string
	}{
		{[]supersession{{"c", "a"}},
			"c runs again on newer input from a; the decision being applied stands",
			"Escalation from c withdrawn: it runs again on newer input from a",
			"Withdrawn: c, whose escalation this pass answered, runs again on newer input from a; no escalation is left to answer"},
		{[]supersession{{"c", "a"}, {"d", "a"}, {"c", "a"}},
			"c and d run again on newer input from a; the decision being applied stands",
			"Escalations from c and d withdrawn: they run again on newer input from a",
			"Withdrawn: c and d, whose escalations this pass answered, run again on newer input from a; no escalation is left to answer"},
		{[]supersession{{"e", "b"}, {"c", "a"}, {"d", "b"}},
			"e, c and d run again on newer input from b and a; the decision being applied stands",
			"Escalations from e, c and d withdrawn: they run again on newer input from b and a",
			"Withdrawn: e, c and d, whose escalations this pass answered, run again on newer input from b and a; no escalation is left to answer"},
	}
	for _, c := range cases {
		words := wordWithdrawal(c.superseded)
		assert.Equal(t, c.stands, words.stands())
		assert.Equal(t, c.partial, words.partial())
		assert.Equal(t, c.full, words.full())
	}
}
