package workflow

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/mock"
	"go.temporal.io/sdk/temporal"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/activity"
)

// gate adds a human node that waits a day for its decision.
func (g *graphSpec) gate(label string) uuid.UUID {
	id := uuid.New()
	g.nodes = append(g.nodes, fmt.Sprintf(
		`{"templateNodeId": "%s", "label": "%s", "executorType": "human", "timeoutSeconds": 86400}`, id, label))
	return id
}

// edgeID is the id of the one edge from → to.
func (g *graphSpec) edgeID(from, to uuid.UUID) uuid.UUID {
	snap, err := ParseSnapshot(g.json())
	if err != nil {
		panic(err)
	}
	for _, edge := range snap.Edges {
		if edge.SourceNodeID == from && edge.TargetNodeID == to {
			return edge.TemplateEdgeID
		}
	}
	panic(fmt.Sprintf("no edge %s → %s", from, to))
}

// resent is p → busy beside p → r, where r sends the work back to p once: p's second pass reaches
// busy again while busy's first pass is still running or waiting.
type resent struct {
	runID, p, busy, r uuid.UUID
	g                 *graphSpec
}

func newResent(runID uuid.UUID, g *graphSpec, busy uuid.UUID) resent {
	c := resent{runID: runID, g: g, busy: busy}
	c.p = g.node("p", entrypoint)
	c.r = g.node("r", "")
	g.edge(c.p, busy)
	g.edge(c.p, c.r)
	g.sendBack(c.r, c.p, "again")
	g.endOn(c.r, "done")
	return c
}

func (c resent) decide(rows *nodeRows) {
	rows.decisions[rowKey{c.r, 1}] = "again"
	rows.decisions[rowKey{c.r, 2}] = "done"
}

// newRunningCollision is resent with an agent t held for an hour. r holds for ten minutes, so p's
// second pass reaches t ten minutes into t's first pass, which returns while t's second still runs.
func (s *DAGExecutorTestSuite) newRunningCollision() (resent, *nodeRows) {
	g := &graphSpec{}
	t := g.node("t", `, "configOverrides": {"model_first_iteration": "model-first", "model_subsequent_iteration": "model-later"}`)
	c := newResent(s.dagRunID(), g, t)
	rows := s.fakeNodeRows(c.runID, g.json(), map[uuid.UUID]time.Duration{t: time.Hour, c.r: 10 * time.Minute})
	c.decide(rows)
	return c, rows
}

// TestNewerInputReplacesARunningPass: p's second pass reaches t while t's first pass runs. That pass
// works from p's older output, so it is stopped and invalidated, and t runs again on the new input.
// The new pass is not a review decision, so t keeps its first-iteration model.
func (s *DAGExecutorTestSuite) TestNewerInputReplacesARunningPass() {
	c, rows := s.newRunningCollision()
	t := c.busy

	s.runDAG(c.runID)

	t1 := rows.row(t, 1)
	s.Equal([]int{1, 2}, rows.createAttempts(t))
	s.Equal([]string{"invalidated"}, rows.statusesOf(t1))
	s.Equal([]uuid.UUID{t1}, rows.deletedJobs(), "the stale pass's workload is deleted")
	s.Contains(rows.logsOf(t1), "warn: Replaced by newer input from p; this pass is invalidated")
	s.Equal("model-first", rows.model(t, 2), "a replacement keeps the pass's review count")
	s.Equal([]uuid.UUID{rows.row(c.p, 1), rows.row(c.p, 2)}, rows.ranWith(c.p))
	s.Equal("completed", rows.finalRunStatus())
}

// TestLateCompletionOfAReplacedPassIsIgnored: t's first pass returns after it was replaced. Its
// result is from stale input, so it neither completes t nor routes anywhere; only t's second pass does.
func (s *DAGExecutorTestSuite) TestLateCompletionOfAReplacedPassIsIgnored() {
	c, rows := s.newRunningCollision()
	t := c.busy

	s.runDAG(c.runID)

	t1, t2 := rows.row(t, 1), rows.row(t, 2)
	s.Equal([]uuid.UUID{t1, t2}, rows.ranWith(t), "the replaced pass's agent step still returns")
	s.Equal([]string{"invalidated"}, rows.statusesOf(t1))
	s.Equal([]string{"completed"}, rows.statusesOf(t2), "t completes once, as its second pass")
	s.Equal([]uuid.UUID{t2}, rows.decisionReadsOf(t), "only the second pass's decision is read")
	var logged []int
	for _, entry := range rows.runLog {
		if entry.NodeLabel == "t" {
			logged = append(logged, entry.Iteration)
		}
	}
	s.Equal([]int{2}, logged, "the run log names only the second pass")
	s.Equal("completed", rows.finalRunStatus())
}

// TestRefusedReplacementLeavesTheBusyPassRunning: the new pass's create is refused. The busy pass is
// stopped only once its successor exists, so here it runs on and completes, and p fails as a refused
// activation does, retryable by its operator.
func (s *DAGExecutorTestSuite) TestRefusedReplacementLeavesTheBusyPassRunning() {
	c, rows := s.newRunningCollision()
	t := c.busy
	rows.refuse = func(p activity.CreateNodeExecParams) error {
		if p.TemplateNodeID == t && p.Iteration == 2 {
			return temporal.NewNonRetryableApplicationError("organization quota exceeded", "QUOTA_EXCEEDED", nil)
		}
		return nil
	}

	s.runDAG(c.runID)

	t1 := rows.row(t, 1)
	s.Equal([]int{1, 2}, rows.createAttempts(t))
	s.Equal([]string{"completed"}, rows.statusesOf(t1), "the busy pass is neither stopped nor invalidated")
	s.Empty(rows.deletedJobs())
	failures := rows.failures(rows.row(c.p, 2))
	s.Require().Len(failures, 1)
	s.True(strings.HasPrefix(failures[0], "failed to activate t: "), failures[0])
}

// TestSecondEscalationKeepsTheFirstEscalationsJoinWaiting: a and b escalate one minute apart, so
// b's escalation replaces the Supervisor's pass that a's opened. a's escalation is still undecided,
// so joinA, which a feeds, waits for the Supervisor's route to a and runs once, after a's new pass.
func (s *DAGExecutorTestSuite) TestSecondEscalationKeepsTheFirstEscalationsJoinWaiting() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("start", entrypoint)
	a := g.node("a", "")
	b := g.node("b", "")
	x := g.node("x", "")
	y := g.node("y", "")
	joinA := g.node("joinA", "")
	joinB := g.node("joinB", "")
	supervisor := g.supervisor()
	g.edge(start, a)
	g.edge(start, b)
	g.edge(start, x)
	g.edge(start, y)
	g.edge(a, joinA)
	g.edge(x, joinA)
	g.edge(b, joinB)
	g.edge(y, joinB)
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{a: time.Minute, b: 2 * time.Minute})
	rows.decisions[rowKey{a, 1}] = "escalate"
	rows.decisions[rowKey{b, 1}] = "escalate"
	rows.decisions[rowKey{supervisor, 2}] = "route:a"
	s.env.RegisterDelayedCallback(func() {
		pass2 := rows.row(supervisor, 2)
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+pass2.String(),
			HumanDecisionSignal{NodeExecutionID: pass2.String(), Decision: "route:a"})
	}, 10*time.Minute)

	s.runDAG(runID)

	s.Equal([]int{1, 2}, rows.createAttempts(supervisor), "b's escalation replaces the Supervisor's pass")
	s.Equal([]int{1, 2}, rows.createAttempts(a), "the route runs a again")
	s.Equal([]int{1}, rows.createAttempts(joinA), "joinA runs once")
	s.Equal([]uuid.UUID{rows.row(joinA, 1)}, rows.ranWith(joinA))
	order := rows.finishOrder()
	s.Less(lastIndexOf(order, a), indexOf(order, joinA), "joinA waits for a's routed pass")
	s.Equal("completed", rows.finalRunStatus())
}

// TestReplacedGateStopsWaitingAndOpensTheNewPass: p's second pass reaches gate g while its first
// pass waits for a reviewer. That pass stops waiting, with no workload to delete, and the new pass
// opens; a decision sent to the old pass is never applied, and one sent to the new pass ends the run.
func (s *DAGExecutorTestSuite) TestReplacedGateStopsWaitingAndOpensTheNewPass() {
	g := &graphSpec{}
	gate := g.gate("g")
	c := newResent(s.dagRunID(), g, gate)
	g.endOn(gate, "approved")
	rows := s.fakeNodeRows(c.runID, g.json(), nil)
	c.decide(rows)
	rows.decisions[rowKey{gate, 2}] = "approved"
	g1 := uuid.New()
	rows.preset[gate] = g1
	// Never received, so the SDK logs "WARN Workflow has unhandled signals" for it: expected.
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+g1.String(),
			HumanDecisionSignal{NodeExecutionID: g1.String(), Decision: "approved"})
	}, time.Minute)
	s.env.RegisterDelayedCallback(func() {
		g2 := rows.row(gate, 2)
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+g2.String(),
			HumanDecisionSignal{NodeExecutionID: g2.String(), Decision: "approved"})
	}, 2*time.Minute)

	s.runDAG(c.runID)

	g2 := rows.row(gate, 2)
	s.Equal([]int{1, 2}, rows.createAttempts(gate))
	s.Equal([]string{"awaiting_human", "invalidated"}, rows.statusesOf(g1))
	s.Empty(rows.deletedJobs(), "a gate has no workload to delete")
	s.Equal([]activity.GateRef{{RunID: c.runID, NodeExecutionID: g1}, {RunID: c.runID, NodeExecutionID: g2}},
		s.claimedRefs(), "the new pass asks for its own held approval")
	s.Equal([]uuid.UUID{g2}, rows.writtenDecisions(), "the old pass's decision is never applied")
	s.Equal([]uuid.UUID{g2}, rows.decisionReadsOf(gate))
	s.Equal("completed", rows.finalRunStatus())
}

// TestInputWhileAnApprovalIsAppliedLeavesTheApprovalStanding: g is approved a minute in and its
// merge step runs for half an hour. p's second pass reaches g during it. g is answered, so it is
// not replaced: the input is dropped, the merge finishes, and g routes on its approval.
func (s *DAGExecutorTestSuite) TestInputWhileAnApprovalIsAppliedLeavesTheApprovalStanding() {
	g := &graphSpec{}
	gate := g.gate("g")
	c := newResent(s.dagRunID(), g, gate)
	next := g.node("next", "")
	g.edgeOn(gate, next, "approved")
	pr := activity.GatePR{RowID: uuid.New(), OwnerRepo: "acme/app", Number: 7, Label: "app", DefaultBranch: "main"}
	s.env.OnActivity("PlanGateFinalize", mock.Anything, mock.Anything).
		Return(activity.GatePlan{Outcome: activity.GatePlanProceed, PRs: []activity.GatePR{pr}, MergeMethod: "squash"}, nil).Once()
	s.env.OnActivity("RunGateGitHubSteps", mock.Anything, mock.Anything).
		After(30*time.Minute).Return(activity.GateGitHubResult{}, nil).Once()
	s.env.OnActivity("CompleteGateFinalize", mock.Anything, mock.Anything).
		Return(activity.GateStepResult{Outcome: activity.GateStepCompleted, Result: "merged", AttachmentRefs: "{}"}, nil).Once()
	rows := s.fakeNodeRows(c.runID, g.json(), map[uuid.UUID]time.Duration{c.r: 10 * time.Minute})
	c.decide(rows)
	rows.decisions[rowKey{gate, 1}] = "approved"
	g1 := uuid.New()
	rows.preset[gate] = g1
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+g1.String(),
			HumanDecisionSignal{NodeExecutionID: g1.String(), Decision: "approved", ApprovalID: "a1"})
	}, time.Minute)

	s.runDAG(c.runID)

	s.Equal([]int{1}, rows.createAttempts(gate), "no second pass")
	s.Equal([]string{"awaiting_human", "completed"}, rows.statusesOf(g1), "never invalidated")
	s.Equal([]uuid.UUID{g1}, rows.decisionReadsOf(gate))
	s.Equal([]uuid.UUID{rows.row(next, 1)}, rows.ranWith(next), "the approved edge fires")
	warn := "warn: Input from p arrived while the approval of g was being applied; the approval stands"
	s.Contains(rows.logsOf(g1), warn)
	s.Contains(rows.logsOf(rows.row(c.p, 2)), warn)
	s.Equal("wont_come", s.lastEdgeStates()[g.edgeID(c.p, gate)], "g never took in p's dropped input")
	s.Equal("completed", rows.finalRunStatus())
}

// approvalDuringReplacement is resent with gate g, g --approved--> next. p's second pass reaches g
// ten minutes in, while g waits, and g's replacement create takes five minutes. g is approved two
// minutes into that create, and its merge step runs for half an hour.
type approvalDuringReplacement struct {
	resent
	gate, next, g1 uuid.UUID
	rows           *nodeRows
}

// newApprovalDuringReplacement stubs the gate's finalize; stub, called after any expectation that
// must precede fakeNodeRows' catch-alls, stubs the rest.
func (s *DAGExecutorTestSuite) newApprovalDuringReplacement(merged activity.GateGitHubResult) *approvalDuringReplacement {
	g := &graphSpec{}
	gate := g.gate("g")
	a := &approvalDuringReplacement{resent: newResent(s.dagRunID(), g, gate), gate: gate, g1: uuid.New()}
	a.next = g.node("next", "")
	g.edgeOn(gate, a.next, "approved")
	pr := activity.GatePR{RowID: uuid.New(), OwnerRepo: "acme/app", Number: 7, Label: "app", DefaultBranch: "main"}
	s.env.OnActivity("PlanGateFinalize", mock.Anything, mock.Anything).
		Return(activity.GatePlan{Outcome: activity.GatePlanProceed, PRs: []activity.GatePR{pr}, MergeMethod: "squash"}, nil).Once()
	s.env.OnActivity("RunGateGitHubSteps", mock.Anything, mock.Anything).After(30*time.Minute).Return(merged, nil).Once()
	s.env.OnActivity("CreateNodeExecution", mock.Anything, mock.MatchedBy(func(p activity.CreateNodeExecParams) bool {
		return p.TemplateNodeID == gate && p.Iteration == 2
	})).After(5 * time.Minute).Return(func(ctx context.Context, p activity.CreateNodeExecParams) (uuid.UUID, error) {
		return a.rows.create(ctx, p)
	}).Once()
	return a
}

func (a *approvalDuringReplacement) stub(s *DAGExecutorTestSuite) {
	a.rows = s.fakeNodeRows(a.runID, a.g.json(), map[uuid.UUID]time.Duration{a.r: 10 * time.Minute})
	a.rows.preset[a.gate] = a.g1
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+a.g1.String(),
			HumanDecisionSignal{NodeExecutionID: a.g1.String(), Decision: "approved", ApprovalID: "a1"})
	}, 12*time.Minute)
}

// TestApprovalLandingDuringTheReplacementsCreateStands: g was waiting when p's second pass decided to
// replace it, but its approval starts applying while the replacement's row is created. The approval
// stands: the merge is not cancelled, the new row is voided, and g routes on its approval.
func (s *DAGExecutorTestSuite) TestApprovalLandingDuringTheReplacementsCreateStands() {
	a := s.newApprovalDuringReplacement(activity.GateGitHubResult{})
	s.env.OnActivity("CompleteGateFinalize", mock.Anything, mock.Anything).
		Return(activity.GateStepResult{Outcome: activity.GateStepCompleted, Result: "merged", AttachmentRefs: "{}"}, nil).Once()
	a.stub(s)
	a.decide(a.rows)
	a.rows.decisions[rowKey{a.gate, 1}] = "approved"

	s.runDAG(a.runID)

	rows := a.rows
	s.Equal([]int{1, 2}, rows.createAttempts(a.gate), "the replacement's row was created before the approval landed")
	s.Equal([]string{"awaiting_human", "completed"}, rows.statusesOf(a.g1), "never invalidated")
	s.Equal([]string{"invalidated"}, rows.statusesOf(rows.row(a.gate, 2)), "the replacement's row is voided")
	s.Equal([]uuid.UUID{rows.row(a.next, 1)}, rows.ranWith(a.next), "the approved edge fires")
	warn := "warn: Input from p arrived while the approval of g was being applied; the approval stands"
	s.Contains(rows.logsOf(a.g1), warn)
	s.Contains(rows.logsOf(rows.row(a.p, 2)), warn)
	s.Equal("wont_come", s.lastEdgeStates()[a.g.edgeID(a.p, a.gate)], "p's edge fed only the voided pass")
	s.Equal("completed", rows.finalRunStatus())
}

// TestGateKeptOverAVoidedReplacementIsReplacedPastIt: as above, but the merge step is refused, so g
// waits again on its first pass. When p's third pass then replaces it, the new pass goes past the
// voided row's iteration instead of colliding with it.
func (s *DAGExecutorTestSuite) TestGateKeptOverAVoidedReplacementIsReplacedPastIt() {
	a := s.newApprovalDuringReplacement(activity.GateGitHubResult{Refused: "a check failed"})
	s.env.OnActivity("RefuseGateApproval", mock.Anything, mock.Anything).Return(nil).Once()
	// r's second pass outlasts the merge step, so p's third pass reaches g after the refusal.
	s.env.OnActivity("ExecuteAINodeFromSnapshot", mock.Anything, mock.MatchedBy(func(p activity.ExecuteAINodeFromSnapshotParams) bool {
		return p.Identity.TemplateNodeID == a.r && p.Node.Iteration == 2
	})).After(40 * time.Minute).Return(func(ctx context.Context, p activity.ExecuteAINodeFromSnapshotParams) (activity.CallbackResult, error) {
		return a.rows.execute(ctx, p)
	}).Once()
	a.stub(s)
	a.rows.decisions[rowKey{a.r, 1}] = "again"
	a.rows.decisions[rowKey{a.r, 2}] = "again"
	a.rows.decisions[rowKey{a.r, 3}] = "done"
	a.rows.decisions[rowKey{a.gate, 3}] = "approved"
	s.env.RegisterDelayedCallback(func() {
		g3 := a.rows.row(a.gate, 3)
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+g3.String(),
			HumanDecisionSignal{NodeExecutionID: g3.String(), Decision: "approved"})
	}, 90*time.Minute)

	s.runDAG(a.runID)

	rows := a.rows
	s.Equal([]int{1, 2, 3}, rows.createAttempts(a.gate), "the later replacement goes past the voided row")
	s.Equal([]string{"invalidated"}, rows.statusesOf(rows.row(a.gate, 2)))
	s.Equal([]string{"awaiting_human", "invalidated"}, rows.statusesOf(a.g1), "replaced once its approval was refused")
	s.Equal([]uuid.UUID{rows.row(a.next, 1)}, rows.ranWith(a.next), "the third pass's approval routes")
	s.Equal("completed", rows.finalRunStatus())
}

// TestParkedPassReplacedWhileParkedIsNotResumed: t's first pass parks on a quota until 30 minutes in,
// and p's second pass replaces it at 10 minutes. The replacement stops the park, so the parked pass
// is neither invalidated again nor resumed as another pass.
func (s *DAGExecutorTestSuite) TestParkedPassReplacedWhileParkedIsNotResumed() {
	g := &graphSpec{}
	t := g.node("t", "")
	c := newResent(s.dagRunID(), g, t)
	// Registered before fakeNodeRows' catch-alls: testify takes the first matching expectation.
	resumeAt := s.env.Now().Add(30 * time.Minute)
	s.env.OnActivity("ExecuteAINodeFromSnapshot", mock.Anything, mock.MatchedBy(func(p activity.ExecuteAINodeFromSnapshotParams) bool {
		return p.Identity.TemplateNodeID == t && p.Node.Iteration == 1
	})).Return(activity.CallbackResult{Status: "rate_limited", ResumeAt: resumeAt}, nil).Once()
	// t's second pass outlasts the park, so the park ends while the run is still going.
	rows := s.fakeNodeRows(c.runID, g.json(), map[uuid.UUID]time.Duration{c.r: 10 * time.Minute, t: time.Hour})
	c.decide(rows)
	timers := s.watchTimers()

	s.runDAG(c.runID)

	park := timers.scheduledFor(30 * time.Minute)
	s.Require().Len(park, 1)
	s.Equal(park, timers.canceledIDs(), "the replacement stops the park's timer")
	s.Equal([]int{1, 2}, rows.createAttempts(t), "no pass 3 when the park ends")
	s.Equal([]string{"invalidated"}, rows.statusesOf(rows.row(t, 1)), "invalidated once, by the replacement")
	s.Equal([]uuid.UUID{rows.row(t, 2)}, rows.ranWith(t))
	s.Equal("completed", rows.finalRunStatus())
}
