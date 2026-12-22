package workflow

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/mock"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/activity"
)

// runStatusAt records the run status last written when a gate's decision is persisted and when a
// node's agent step is dispatched.
type runStatusAt struct {
	mu        sync.Mutex
	decisions map[uuid.UUID]string
	dispatch  map[uuid.UUID]string
}

func (r *runStatusAt) decisionOf(gate uuid.UUID) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.decisions[gate]
}

func (r *runStatusAt) dispatchOf(node uuid.UUID) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.dispatch[node]
}

// watchRunStatus records the run status last written at each gate's decision and at each node's
// dispatch. Registered before fakeNodeRows: testify takes the first matching expectation, and
// fakeNodeRows' are catch-alls.
func (s *DAGExecutorTestSuite) watchRunStatus(rows func() *nodeRows) *runStatusAt {
	at := &runStatusAt{decisions: map[uuid.UUID]string{}, dispatch: map[uuid.UUID]string{}}
	s.env.OnActivity("SetNodeDecision", mock.Anything, mock.Anything).
		Return(func(ctx context.Context, p activity.SetNodeDecisionParams) error {
			r := rows()
			r.mu.Lock()
			gate := r.keyOf[p.NodeExecutionID].node
			r.mu.Unlock()
			at.mu.Lock()
			at.decisions[gate] = r.finalRunStatus()
			at.mu.Unlock()
			return r.setDecision(ctx, p)
		})
	s.env.OnActivity("ExecuteAINodeFromSnapshot", mock.Anything, mock.Anything).
		Return(func(ctx context.Context, p activity.ExecuteAINodeFromSnapshotParams) (activity.CallbackResult, error) {
			r := rows()
			at.mu.Lock()
			at.dispatch[p.Identity.TemplateNodeID] = r.finalRunStatus()
			at.mu.Unlock()
			return r.execute(ctx, p)
		})
	return at
}

// decideAt signals decision on gate's first pass at, as a person deciding it does.
func (s *DAGExecutorTestSuite) decideAt(rows *nodeRows, gate uuid.UUID, decision string, at time.Duration) {
	rows.decisions[rowKey{gate, 1}] = decision
	s.env.RegisterDelayedCallback(func() {
		exec := rows.row(gate, 1)
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+exec.String(), HumanDecisionSignal{
			NodeExecutionID: exec.String(), Decision: decision,
		})
	}, at)
}

// TestRunAwaitsAPersonWhileAnyGateStillWaits: start opens two gates beside an agent node, all three
// feeding j. b completes while both gates wait, then g1 is decided while g2 still waits: the run reads
// awaiting_human throughout, as opening the gates wrote it. Once g2, the last waiting gate, is decided,
// the run reads running while j runs.
func (s *DAGExecutorTestSuite) TestRunAwaitsAPersonWhileAnyGateStillWaits() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("start", entrypoint)
	g1 := g.gate("g1")
	g2 := g.gate("g2")
	b := g.node("b", "")
	j := g.node("j", "")
	g.edge(start, g1)
	g.edge(start, g2)
	g.edge(start, b)
	g.edgeOn(g1, j, "approved")
	g.edgeOn(g2, j, "approved")
	g.edge(b, j)

	var rows *nodeRows
	at := s.watchRunStatus(func() *nodeRows { return rows })
	rows = s.fakeNodeRows(runID, g.json(), nil)
	s.decideAt(rows, g1, "approved", 10*time.Minute)
	s.decideAt(rows, g2, "approved", 20*time.Minute)

	s.runDAG(runID)

	s.Equal("awaiting_human", at.decisionOf(g1), "b completed while both gates waited")
	s.Equal("awaiting_human", at.decisionOf(g2), "g1 was decided while g2 still waited")
	s.Equal("running", at.dispatchOf(j), "no gate waits once g2 is decided")
	s.Equal("completed", rows.finalRunStatus())
}

// TestResumedRunAwaitsAPersonWhileAGateWaits: the run is paused and resumed while its gate waits for a
// person. Resuming writes the run back to awaiting_human, not running.
func (s *DAGExecutorTestSuite) TestResumedRunAwaitsAPersonWhileAGateWaits() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("start", entrypoint)
	gate := g.gate("gate")
	j := g.node("j", "")
	g.edge(start, gate)
	g.edgeOn(gate, j, "approved")

	var rows *nodeRows
	at := s.watchRunStatus(func() *nodeRows { return rows })
	rows = s.fakeNodeRows(runID, g.json(), nil)
	s.env.RegisterDelayedCallback(func() { s.env.SignalWorkflow(SignalPause, nil) }, 5*time.Minute)
	s.env.RegisterDelayedCallback(func() { s.env.SignalWorkflow(SignalResume, nil) }, 10*time.Minute)
	s.decideAt(rows, gate, "approved", 20*time.Minute)

	s.runDAG(runID)

	s.Contains(rows.runStatuses, "paused")
	s.Equal("awaiting_human", at.decisionOf(gate), "the gate still waited when the run resumed")
	s.Equal("running", at.dispatchOf(j))
	s.Equal("completed", rows.finalRunStatus())
}

// TestFailedLastGateBesideARunningBranchLeavesTheRunRunning: g, the run's only gate, times out a minute in
// while b runs for ten. The failure leaves no gate waiting, so the run reads running while b runs on, not
// awaiting a person until b completes.
func (s *DAGExecutorTestSuite) TestFailedLastGateBesideARunningBranchLeavesTheRunRunning() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("start", entrypoint)
	gate := uuid.New()
	g.nodes = append(g.nodes, fmt.Sprintf(
		`{"templateNodeId": "%s", "label": "g", "executorType": "human", "timeoutSeconds": 60}`, gate))
	b := g.node("b", "")
	g.edge(start, gate)
	g.edge(start, b)
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{b: 10 * time.Minute})
	var whileBRuns string
	s.env.RegisterDelayedCallback(func() { whileBRuns = rows.finalRunStatus() }, 5*time.Minute)

	s.runDAG(runID)

	s.Equal([]string{"human gate timed out after 60s"}, rows.failures(rows.row(gate, 1)))
	s.Equal("running", whileBRuns, "g failed while b still ran")
	s.Equal([]string{"running", "awaiting_human", "running", "awaiting_retry", "failed"}, rows.runStatuses)
}

// TestReplacedGateWhoseNewPassOpensAtOnceWritesNoStatus: p's second pass replaces gate g's waiting pass, and
// g's new pass opens in the same step. The run awaits a person throughout, so the replacement writes no
// status: no running between the two passes, and nothing for the completions that leave the status as it was.
func (s *DAGExecutorTestSuite) TestReplacedGateWhoseNewPassOpensAtOnceWritesNoStatus() {
	g := &graphSpec{}
	gate := g.gate("g")
	c := newResent(s.dagRunID(), g, gate)
	g.endOn(gate, "approved")
	rows := s.fakeNodeRows(c.runID, g.json(), nil)
	c.decide(rows)
	s.env.RegisterDelayedCallback(func() {
		g2 := rows.row(gate, 2)
		rows.decisions[rowKey{gate, 2}] = "approved"
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+g2.String(),
			HumanDecisionSignal{NodeExecutionID: g2.String(), Decision: "approved"})
	}, 2*time.Minute)

	s.runDAG(c.runID)

	s.Equal([]int{1, 2}, rows.createAttempts(gate), "p's second pass replaced g's first")
	s.Equal([]string{"awaiting_human", "invalidated"}, rows.statusesOf(rows.row(gate, 1)))
	s.Equal([]string{"running", "awaiting_human", "completed"}, rows.runStatuses)
}

// TestUnchangedRunStatusIsNotWrittenAgain: a → b → c, all agent nodes. No completion changes the run's status,
// so nothing is written between running and completed.
func (s *DAGExecutorTestSuite) TestUnchangedRunStatusIsNotWrittenAgain() {
	g := &graphSpec{}
	runID := s.dagRunID()
	a := g.node("a", entrypoint)
	b := g.node("b", "")
	c := g.node("c", "")
	g.edge(a, b)
	g.edge(b, c)
	rows := s.fakeNodeRows(runID, g.json(), nil)

	s.runDAG(runID)

	s.Equal([]uuid.UUID{a, b, c}, rows.finishOrder())
	s.Equal([]string{"running", "completed"}, rows.runStatuses)
}
