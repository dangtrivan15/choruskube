package workflow

import (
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

// TestParkedPassReplacedWhileParkedIsNotResumed: t's first pass parks on a quota until 30 minutes in,
// and p's second pass replaces it at 10 minutes. When the park ends, the parked pass is no longer
// t's, so it is neither invalidated again nor resumed as another pass.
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

	s.runDAG(c.runID)

	s.Equal([]int{1, 2}, rows.createAttempts(t), "no pass 3 when the park ends")
	s.Equal([]string{"invalidated"}, rows.statusesOf(rows.row(t, 1)), "invalidated once, by the replacement")
	s.Equal([]uuid.UUID{rows.row(t, 2)}, rows.ranWith(t))
	s.Equal("completed", rows.finalRunStatus())
}
