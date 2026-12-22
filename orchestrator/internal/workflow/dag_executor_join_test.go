package workflow

import (
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/mock"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/activity"
)

// graphSpec builds a run's graph snapshot. Every node is an AI node unless built otherwise.
type graphSpec struct {
	nodes []string
	edges []string
	// agents are the AI nodes in the order they were added, and labels their labels.
	agents []uuid.UUID
	labels map[uuid.UUID]string
	// hub and end are the Supervisor and End, uuid.Nil until added.
	hub, end uuid.UUID
}

// node adds an AI node; fields is further JSON for the node object, each entry led by a comma.
func (g *graphSpec) node(label, fields string) uuid.UUID {
	id := uuid.New()
	g.nodes = append(g.nodes, fmt.Sprintf(
		`{"templateNodeId": "%s", "label": "%s", "executorType": "ai", "timeoutSeconds": 1800%s}`, id, label, fields))
	if g.labels == nil {
		g.labels = map[uuid.UUID]string{}
	}
	g.agents = append(g.agents, id)
	g.labels[id] = label
	return id
}

// supervisor adds the template's routing hub; json() gives it its generated edges.
func (g *graphSpec) supervisor() uuid.UUID {
	g.hub = uuid.New()
	g.nodes = append(g.nodes, fmt.Sprintf(
		`{"templateNodeId": "%s", "label": "supervisor", "executorType": "human", "timeoutSeconds": 3600, "configOverrides": {"routing_hub": true}}`, g.hub))
	return g.hub
}

// add adds an edge of kind; an empty condition fires on every decision.
func (g *graphSpec) add(from, to uuid.UUID, kind, condition string) {
	cond := ""
	if condition != "" {
		cond = fmt.Sprintf(`, "condition": "%s"`, condition)
	}
	g.edges = append(g.edges, fmt.Sprintf(
		`{"templateEdgeId": "%s", "sourceNodeId": "%s", "targetNodeId": "%s", "kind": "%s"%s}`,
		uuid.New(), from, to, kind, cond))
}

func (g *graphSpec) edge(from, to uuid.UUID) { g.add(from, to, "forward", "") }

func (g *graphSpec) edgeOn(from, to uuid.UUID, condition string) {
	g.add(from, to, "forward", condition)
}

// sendBack adds an edge declared as sending work back; an empty condition fires on every decision.
func (g *graphSpec) sendBack(from, to uuid.UUID, condition string) {
	g.add(from, to, "send_back", condition)
}

// endOn ends from's path on decision, through the template's one End node.
func (g *graphSpec) endOn(from uuid.UUID, decision string) {
	if g.end == uuid.Nil {
		g.end = uuid.New()
		g.nodes = append(g.nodes, endNodeJSON(g.end))
	}
	g.add(from, g.end, "end", decision)
}

func (g *graphSpec) json() string {
	edges := append([]string(nil), g.edges...)
	if g.hub != uuid.Nil {
		for _, id := range g.agents {
			edges = append(edges, fmt.Sprintf(
				`{"templateEdgeId": "%s", "sourceNodeId": "%s", "targetNodeId": "%s", "condition": "%s", "kind": "escalate"}`,
				uuid.New(), id, g.hub, EscalateDecision))
			edges = append(edges, fmt.Sprintf(
				`{"templateEdgeId": "%s", "sourceNodeId": "%s", "targetNodeId": "%s", "condition": "route:%s", "kind": "re_route"}`,
				uuid.New(), g.hub, id, g.labels[id]))
		}
	}
	return `{"nodes": [` + strings.Join(g.nodes, ",") + `], "edges": [` + strings.Join(edges, ",") + `]}`
}

const entrypoint = `, "isEntrypoint": true`

func lastIndexOf(ids []uuid.UUID, id uuid.UUID) int {
	last := -1
	for i, v := range ids {
		if v == id {
			last = i
		}
	}
	return last
}

// unevenJoin is start → a → join beside start → b → c → join. b holds for a minute, so a
// completes and activates join while c, join's other predecessor, is not activated yet.
type unevenJoin struct {
	runID, start, a, b, c, join uuid.UUID
	rows                        *nodeRows
}

func (s *DAGExecutorTestSuite) newUnevenJoin() unevenJoin {
	g := &graphSpec{}
	u := unevenJoin{runID: s.dagRunID()}
	u.start = g.node("start", entrypoint)
	u.a = g.node("a", "")
	u.b = g.node("b", "")
	u.c = g.node("c", "")
	u.join = g.node("join", "")
	g.edge(u.start, u.a)
	g.edge(u.start, u.b)
	g.edge(u.a, u.join)
	g.edge(u.b, u.c)
	g.edge(u.c, u.join)
	u.rows = s.fakeNodeRows(u.runID, g.json(), map[uuid.UUID]time.Duration{u.b: time.Minute})
	return u
}

// TestUnevenJoinWaitsForTheLongBranch: join must not run on a alone, while b can still reach c.
// Run early, it runs a second time when c completes.
func (s *DAGExecutorTestSuite) TestUnevenJoinWaitsForTheLongBranch() {
	u := s.newUnevenJoin()

	s.runDAG(u.runID)

	s.Equal([]int{1}, u.rows.createAttempts(u.join), "join is activated once")
	s.Equal([]uuid.UUID{u.rows.row(u.join, 1)}, u.rows.ranWith(u.join), "join runs once")
	order := u.rows.finishOrder()
	s.Less(indexOf(order, u.c), indexOf(order, u.join), "join runs after c")
	s.Equal("completed", u.rows.finalRunStatus())
}

// TestJoinWaitsForADecisionThenSkipsTheUntakenBranch: decide picks between a and b, both join's
// predecessors. While decide runs it can reach either, so join waits; once it picks a, nothing
// can reach b any more, so join runs after a without waiting for b.
func (s *DAGExecutorTestSuite) TestJoinWaitsForADecisionThenSkipsTheUntakenBranch() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("start", entrypoint)
	x := g.node("x", "")
	decide := g.node("decide", "")
	a := g.node("a", "")
	b := g.node("b", "")
	join := g.node("join", "")
	g.edge(start, x)
	g.edge(start, decide)
	g.edge(x, join)
	g.edgeOn(decide, a, "left")
	g.edgeOn(decide, b, "right")
	g.edge(a, join)
	g.edge(b, join)
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{decide: time.Minute})
	rows.decisions[rowKey{decide, 1}] = "left"

	s.runDAG(runID)

	s.Empty(rows.createAttempts(b), "the untaken branch never runs")
	s.Equal([]int{1}, rows.createAttempts(join))
	s.Equal([]uuid.UUID{rows.row(join, 1)}, rows.ranWith(join))
	order := rows.finishOrder()
	s.Less(indexOf(order, a), indexOf(order, join), "join runs after the taken branch")
	s.Equal("completed", rows.finalRunStatus())
}

// TestReviewLoopUpstreamHoldsTheJoin: review is join's predecessor. Its first pass sends impl
// back for revision, which completes review without reaching join; join waits until the pass
// that approves.
func (s *DAGExecutorTestSuite) TestReviewLoopUpstreamHoldsTheJoin() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("start", entrypoint)
	x := g.node("x", "")
	impl := g.node("impl", "")
	review := g.node("review", "")
	join := g.node("join", "")
	g.edge(start, x)
	g.edge(start, impl)
	g.edge(x, join)
	g.edge(impl, review)
	g.edgeOn(review, join, "approved")
	g.sendBack(review, impl, "revised")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{impl: time.Minute})
	rows.decisions[rowKey{review, 1}] = "revised"
	rows.decisions[rowKey{review, 2}] = "approved"

	s.runDAG(runID)

	s.Equal([]int{1, 2}, rows.createAttempts(review), "review loops once")
	s.Equal([]int{1}, rows.createAttempts(join))
	s.Equal([]uuid.UUID{rows.row(join, 1)}, rows.ranWith(join))
	order := rows.finishOrder()
	s.Less(lastIndexOf(order, review), indexOf(order, join), "join runs after the approving review")
	s.Equal("completed", rows.finalRunStatus())
}

// TestLoopBackIntoTheJoinDoesNotHoldIt: check, downstream of join, can send it back for
// revision, so check is also join's predecessor. Only join can activate check, so join must not
// wait for it: waiting would deadlock the run.
func (s *DAGExecutorTestSuite) TestLoopBackIntoTheJoinDoesNotHoldIt() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("start", entrypoint)
	a := g.node("a", "")
	b := g.node("b", "")
	c := g.node("c", "")
	join := g.node("join", "")
	check := g.node("check", "")
	g.edge(start, a)
	g.edge(start, b)
	g.edge(a, join)
	g.edge(b, c)
	g.edge(c, join)
	g.edge(join, check)
	g.sendBack(check, join, "revised")
	g.endOn(check, "approved")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{b: time.Minute})
	rows.decisions[rowKey{check, 1}] = "revised"
	rows.decisions[rowKey{check, 2}] = "approved"

	s.runDAG(runID)

	s.Equal([]int{1, 2}, rows.createAttempts(join), "once on its branches, once on check's revision")
	s.Equal([]uuid.UUID{rows.row(join, 1), rows.row(join, 2)}, rows.ranWith(join))
	s.Equal([]int{1, 2}, rows.createAttempts(check))
	order := rows.finishOrder()
	s.Less(indexOf(order, c), indexOf(order, join), "join's first pass waits for c")
	s.Equal("completed", rows.finalRunStatus())
}

// TestSupervisorRouteToAPendingJoinLeavesItWaitingOnALiveBranch: join waits for c, which b holds
// back for an hour. triage escalates two minutes in and the Supervisor routes to join, which is
// already pending: the route creates nothing, and join still waits while b can reach c.
func (s *DAGExecutorTestSuite) TestSupervisorRouteToAPendingJoinLeavesItWaitingOnALiveBranch() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("start", entrypoint)
	a := g.node("a", "")
	b := g.node("b", "")
	c := g.node("c", "")
	triage := g.node("triage", "")
	join := g.node("join", "")
	supervisor := g.supervisor()
	g.edge(start, a)
	g.edge(start, b)
	g.edge(start, triage)
	g.edge(a, join)
	g.edge(b, c)
	g.edgeOn(c, join, "approved")
	g.endOn(c, "no_decision")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{b: time.Hour, triage: 2 * time.Minute})
	execSupervisor := uuid.New()
	rows.preset[supervisor] = execSupervisor
	rows.decisions[rowKey{triage, 1}] = "escalate"
	rows.decisions[rowKey{supervisor, 1}] = "route:join"
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+execSupervisor.String(), HumanDecisionSignal{
			NodeExecutionID: execSupervisor.String(),
			Decision:        "route:join",
		})
	}, 0)

	s.runDAG(runID)

	s.Equal([]int{1}, rows.createAttempts(join), "the route reuses the pending join")
	s.Equal([]uuid.UUID{rows.row(join, 1)}, rows.ranWith(join))
	order := rows.finishOrder()
	s.Less(indexOf(order, triage), indexOf(order, c), "the route comes before c")
	s.Less(indexOf(order, c), indexOf(order, join), "join still waits for c")
	s.Equal("completed", rows.finalRunStatus())
}

// TestSupervisorRouteReleasesATargetNothingLiveFeeds: review escalates instead of approving, so
// test, final's only predecessor, never runs. The Supervisor routes to final, which nothing live can
// still feed: it runs once without test.
func (s *DAGExecutorTestSuite) TestSupervisorRouteReleasesATargetNothingLiveFeeds() {
	g := &graphSpec{}
	runID := s.dagRunID()
	impl := g.node("impl", entrypoint)
	review := g.node("review", "")
	test := g.node("test", "")
	final := g.node("final", "")
	supervisor := g.supervisor()
	g.edge(impl, review)
	g.edgeOn(review, test, "approved")
	g.edgeOn(test, final, "passed")
	rows := s.fakeNodeRows(runID, g.json(), nil)
	execSupervisor := uuid.New()
	rows.preset[supervisor] = execSupervisor
	rows.decisions[rowKey{review, 1}] = "escalate"
	rows.decisions[rowKey{supervisor, 1}] = "route:final"
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+execSupervisor.String(), HumanDecisionSignal{
			NodeExecutionID: execSupervisor.String(),
			Decision:        "route:final",
		})
	}, 0)

	s.runDAG(runID)

	s.Empty(rows.createAttempts(test), "test never runs")
	s.Equal([]int{1}, rows.createAttempts(final))
	s.Equal([]uuid.UUID{rows.row(final, 1)}, rows.ranWith(final), "final runs once")
	s.Equal("completed", rows.finalRunStatus())
}

// TestJoinReactivatedByALoopWaitsForTheBranchAgain: join sends the run back to start once. On
// that pass a reaches join first again, and c's completion from the first pass must not count
// for it: b's new pass can still reach c.
func (s *DAGExecutorTestSuite) TestJoinReactivatedByALoopWaitsForTheBranchAgain() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("start", entrypoint)
	a := g.node("a", "")
	b := g.node("b", "")
	c := g.node("c", "")
	join := g.node("join", "")
	g.edge(start, a)
	g.edge(start, b)
	g.edge(a, join)
	g.edge(b, c)
	g.edge(c, join)
	g.sendBack(join, start, "revised")
	g.endOn(join, "approved")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{b: time.Minute})
	rows.decisions[rowKey{join, 1}] = "revised"
	rows.decisions[rowKey{join, 2}] = "approved"

	s.runDAG(runID)

	s.Equal([]int{1, 2}, rows.createAttempts(c), "the long branch runs once per pass")
	s.Equal([]int{1, 2}, rows.createAttempts(join), "join runs once per pass")
	s.Equal([]uuid.UUID{rows.row(join, 1), rows.row(join, 2)}, rows.ranWith(join))
	order := rows.finishOrder()
	s.Less(indexOf(order, c), indexOf(order, join), "the first pass waits for c")
	s.Less(lastIndexOf(order, c), lastIndexOf(order, join), "the second pass waits for c's second run")
	s.Equal("completed", rows.finalRunStatus())
}

// TestUntakenBranchInsideALoopDoesNotHoldItsJoin: join --revised--> start could one day take b, but k
// waiting on that would wait on join, which waits on k. Only forward edges hold a node, so k runs on a
// alone, and join waits for c, which d holds back.
func (s *DAGExecutorTestSuite) TestUntakenBranchInsideALoopDoesNotHoldItsJoin() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("start", entrypoint)
	a := g.node("a", "")
	b := g.node("b", "")
	k := g.node("k", "")
	d := g.node("d", "")
	c := g.node("c", "")
	join := g.node("join", "")
	g.edgeOn(start, a, "left")
	g.edgeOn(start, b, "right")
	g.edge(start, d)
	g.edge(a, k)
	g.edge(b, k)
	g.edge(k, join)
	g.edge(d, c)
	g.edge(c, join)
	g.sendBack(join, start, "revised")
	g.endOn(join, "approved")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{d: time.Minute})
	rows.decisions[rowKey{start, 1}] = "left"
	rows.decisions[rowKey{join, 1}] = "approved"

	s.runDAG(runID)

	s.Empty(rows.createAttempts(b))
	s.Equal([]uuid.UUID{rows.row(k, 1)}, rows.ranWith(k), "k runs once, on a alone")
	s.Equal([]int{1}, rows.createAttempts(join))
	s.Equal([]uuid.UUID{rows.row(join, 1)}, rows.ranWith(join))
	order := rows.finishOrder()
	s.Less(indexOf(order, k), indexOf(order, c), "k does not wait for d's branch")
	s.Less(indexOf(order, c), indexOf(order, join), "join waits for c")
	s.Equal("completed", rows.finalRunStatus())
}

// TestFailedBranchHoldsTheJoinUntilItsRetry: b fails, so the run awaits b's retry and can still
// reach c. join waits for that rather than running on a alone and again after the retry.
func (s *DAGExecutorTestSuite) TestFailedBranchHoldsTheJoinUntilItsRetry() {
	u := s.newUnevenJoin()
	u.rows.failing[rowKey{u.b, 1}] = true
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalRetryNode, RetryNodeSignal{TemplateNodeID: u.b.String()})
	}, time.Hour)

	s.runDAG(u.runID)

	s.Contains(u.rows.runStatuses, "awaiting_retry")
	s.Equal([]int{1, 2}, u.rows.createAttempts(u.b), "b is retried")
	s.Equal([]int{1}, u.rows.createAttempts(u.join), "join is activated once")
	s.Equal([]uuid.UUID{u.rows.row(u.join, 1)}, u.rows.ranWith(u.join))
	order := u.rows.finishOrder()
	s.Less(indexOf(order, u.c), indexOf(order, u.join), "join runs after the retried branch")
	s.Equal("completed", u.rows.finalRunStatus())
}

// TestRetriedJoinKeepsTheInputsThatCompletedIntoItsPass: join fails after a completed into it. side
// then sends the run back to s, whose second pass fails, so s can still run a again. Retrying join
// keeps its pass: a's completion still counts, and join runs without waiting on s.
func (s *DAGExecutorTestSuite) TestRetriedJoinKeepsTheInputsThatCompletedIntoItsPass() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("s", entrypoint)
	a := g.node("a", "")
	side := g.node("side", "")
	join := g.node("join", "")
	g.edge(start, a)
	g.edge(start, side)
	g.edge(a, join)
	g.sendBack(side, start, "again")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{side: time.Minute})
	rows.decisions[rowKey{side, 1}] = "again"
	rows.failing[rowKey{join, 1}] = true
	rows.failing[rowKey{start, 2}] = true
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalRetryNode, RetryNodeSignal{TemplateNodeID: join.String()})
	}, time.Hour)

	s.runDAG(runID)

	s.Equal([]int{1, 2}, rows.createAttempts(start), "side sends the run back to s once")
	s.Equal([]int{1, 2}, rows.createAttempts(join))
	s.Equal([]uuid.UUID{rows.row(join, 1), rows.row(join, 2)}, rows.ranWith(join), "the retried join runs")
	s.Equal("failed", rows.finalRunStatus(), "s's failed pass is never retried")
}

// resentWhileJoinWaits is s → a → join beside s → side, where side sends the run back to s once and
// s's second pass fails, so s can still run a again. side holds for a minute, after a completed into join.
type resentWhileJoinWaits struct {
	runID, start, a, side, join uuid.UUID
	g                           *graphSpec
}

func (s *DAGExecutorTestSuite) newResentWhileJoinWaits() resentWhileJoinWaits {
	g := &graphSpec{}
	r := resentWhileJoinWaits{runID: s.dagRunID(), g: g}
	r.start = g.node("s", entrypoint)
	r.a = g.node("a", "")
	r.side = g.node("side", "")
	r.join = g.node("join", "")
	g.edge(r.start, r.a)
	g.edge(r.start, r.side)
	g.edge(r.a, r.join)
	g.sendBack(r.side, r.start, "again")
	return r
}

func (r resentWhileJoinWaits) stub(s *DAGExecutorTestSuite) *nodeRows {
	rows := s.fakeNodeRows(r.runID, r.g.json(), map[uuid.UUID]time.Duration{r.side: time.Minute})
	rows.decisions[rowKey{r.side, 1}] = "again"
	rows.failing[rowKey{r.start, 2}] = true
	return rows
}

// TestRequeuedJoinKeepsTheInputsThatCompletedIntoItsPass: join parks on a quota until 30 minutes in,
// and s's second pass fails meanwhile. The requeued pass keeps its activation: a's completion still
// counts, and join runs without waiting on s.
func (s *DAGExecutorTestSuite) TestRequeuedJoinKeepsTheInputsThatCompletedIntoItsPass() {
	r := s.newResentWhileJoinWaits()
	// Registered before fakeNodeRows' catch-alls: testify takes the first matching expectation.
	resumeAt := s.env.Now().Add(30 * time.Minute)
	s.env.OnActivity("ExecuteAINodeFromSnapshot", mock.Anything, mock.MatchedBy(func(p activity.ExecuteAINodeFromSnapshotParams) bool {
		return p.Identity.TemplateNodeID == r.join && p.Node.Iteration == 1
	})).Return(activity.CallbackResult{Status: "rate_limited", ResumeAt: resumeAt}, nil).Once()
	rows := r.stub(s)

	s.runDAG(r.runID)

	s.Equal([]int{1, 2}, rows.createAttempts(r.start), "side sends the run back to s while join is parked")
	s.Equal([]int{1, 2}, rows.createAttempts(r.join))
	s.Equal([]uuid.UUID{rows.row(r.join, 2)}, rows.ranWith(r.join), "the requeued join runs")
	s.Equal("failed", rows.finalRunStatus(), "s's failed pass is never retried")
}

// TestPauseRecoveredJoinKeepsTheInputsThatCompletedIntoItsPass: join's pass is paused at 2 minutes,
// after s's second pass failed, and its heartbeat times out after the resume. The recovered pass keeps
// its activation: a's completion still counts, and join runs without waiting on s.
func (s *DAGExecutorTestSuite) TestPauseRecoveredJoinKeepsTheInputsThatCompletedIntoItsPass() {
	r := s.newResentWhileJoinWaits()
	paused := uuid.New()
	// Registered before fakeNodeRows' catch-alls: testify takes the first matching expectation.
	s.env.OnActivity("ExecuteAINodeFromSnapshot", mock.Anything, mock.MatchedBy(func(p activity.ExecuteAINodeFromSnapshotParams) bool {
		return p.Identity.NodeExecutionID == paused
	})).After(10*time.Minute).Return(activity.CallbackResult{}, fmt.Errorf("heartbeat timeout"))
	rows := r.stub(s)
	rows.preset[r.join] = paused
	s.pauseResumeAfterStart(paused, 2*time.Minute, 3*time.Minute)

	s.runDAG(r.runID)

	s.Equal([]int{1, 2}, rows.createAttempts(r.start), "side sends the run back to s before the pause")
	s.Equal([]string{"paused", "invalidated"}, rows.statusesOf(paused), "the paused pass is recovered, not failed")
	s.Equal([]int{1, 2}, rows.createAttempts(r.join))
	s.Equal([]uuid.UUID{rows.row(r.join, 2)}, rows.ranWith(r.join), "the recovered join runs")
	s.Equal("failed", rows.finalRunStatus(), "s's failed pass is never retried")
}

// TestReviewedBranchAndAJoinThatSendsWorkBackBothRun: final waits on docs and review's approval, and
// feeds impl a back-edge. impl re-runs on review's revision although final is pending, and final runs
// once, after the approving review.
func (s *DAGExecutorTestSuite) TestReviewedBranchAndAJoinThatSendsWorkBackBothRun() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("s", entrypoint)
	impl := g.node("impl", "")
	review := g.node("review", "")
	docs := g.node("docs", "")
	final := g.node("final", "")
	g.edge(start, impl)
	g.edge(start, docs)
	g.edge(impl, review)
	g.edgeOn(review, final, "approved")
	g.sendBack(review, impl, "revise")
	g.edge(docs, final)
	g.sendBack(final, impl, "revised")
	g.endOn(final, "approved")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{impl: time.Minute})
	rows.decisions[rowKey{review, 1}] = "revise"
	rows.decisions[rowKey{review, 2}] = "approved"
	rows.decisions[rowKey{final, 1}] = "approved"

	s.runDAG(runID)

	s.Equal([]int{1, 2}, rows.createAttempts(impl), "review sends impl back once")
	s.Equal([]uuid.UUID{rows.row(impl, 1), rows.row(impl, 2)}, rows.ranWith(impl))
	s.Equal([]int{1}, rows.createAttempts(final))
	s.Equal([]uuid.UUID{rows.row(final, 1)}, rows.ranWith(final), "final runs once")
	order := rows.finishOrder()
	s.Less(lastIndexOf(order, review), indexOf(order, final), "final waits for the approving review")
	s.Equal("completed", rows.finalRunStatus())
}

// TestNodesWaitingOnEachOtherFailTheRun: s → {a, b} with a → b and b → a, a forward cycle the
// template checks refuse. a and b each wait on the other, so with nothing left to run, completing
// the run would report them as done. Each fails instead, naming what it waits on, and the run awaits
// a retry.
func (s *DAGExecutorTestSuite) TestNodesWaitingOnEachOtherFailTheRun() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("s", entrypoint)
	a := g.node("a", "")
	b := g.node("b", "")
	g.edge(start, a)
	g.edge(start, b)
	g.edge(a, b)
	g.edge(b, a)
	rows := s.fakeNodeRows(runID, g.json(), nil)

	s.runDAG(runID)

	s.Empty(rows.ranWith(a))
	s.Empty(rows.ranWith(b))
	s.Equal([]string{"waiting on b, which can no longer complete"}, rows.failures(rows.row(a, 1)))
	s.Equal([]string{"waiting on a, which can no longer complete"}, rows.failures(rows.row(b, 1)))
	s.Equal([]string{"failed: waiting on a, which can no longer complete"}, rows.runLogOf("b"))
	s.Contains(rows.runStatuses, "awaiting_retry")
	s.Equal("failed", rows.finalRunStatus())
}

// TestFixerLoopUpstreamHoldsTheJoin: review sends impl's work to fix, and fix back to review, while
// join is pending on docs. Only fix is live then, and its way to merge runs through the edge that
// closes the loop. join must still wait for the approving review and merge.
func (s *DAGExecutorTestSuite) TestFixerLoopUpstreamHoldsTheJoin() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("s", entrypoint)
	impl := g.node("impl", "")
	review := g.node("review", "")
	fix := g.node("fix", "")
	merge := g.node("merge", "")
	docs := g.node("docs", "")
	join := g.node("join", "")
	g.edge(start, impl)
	g.edge(start, docs)
	g.edge(impl, review)
	g.edgeOn(review, merge, "approved")
	g.edgeOn(review, fix, "changes")
	g.sendBack(fix, review, "")
	g.edge(merge, join)
	g.edge(docs, join)
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{fix: time.Minute})
	rows.decisions[rowKey{review, 1}] = "changes"
	rows.decisions[rowKey{review, 2}] = "approved"

	s.runDAG(runID)

	s.Equal([]int{1, 2}, rows.createAttempts(review), "fix sends the work back to review once")
	s.Equal([]int{1}, rows.createAttempts(join))
	s.Equal([]uuid.UUID{rows.row(join, 1)}, rows.ranWith(join), "join runs once")
	order := rows.finishOrder()
	s.Less(indexOf(order, merge), indexOf(order, join), "join waits for merge")
	s.Equal("completed", rows.finalRunStatus())
}

// sendBackJoin is s → plan → impl → review --approved--> final, review --revise--> impl and final
// --revised--> impl. final's other predecessor is docs (s → docs → final), or s itself when direct;
// either way final is no further from s than impl, and must still wait for review.
func (s *DAGExecutorTestSuite) runSendBackJoin(direct bool) (impl, review, final uuid.UUID, rows *nodeRows) {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("s", entrypoint)
	plan := g.node("plan", "")
	impl = g.node("impl", "")
	review = g.node("review", "")
	final = g.node("final", "")
	g.edge(start, plan)
	g.edge(plan, impl)
	g.edge(impl, review)
	g.edgeOn(review, final, "approved")
	g.sendBack(review, impl, "revise")
	g.sendBack(final, impl, "revised")
	g.endOn(final, "approved")
	if direct {
		g.edge(start, final)
	} else {
		docs := g.node("docs", "")
		g.edge(start, docs)
		g.edge(docs, final)
	}
	rows = s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{plan: time.Minute})
	rows.decisions[rowKey{review, 1}] = "approved"
	rows.decisions[rowKey{final, 1}] = "approved"

	s.runDAG(runID)
	return impl, review, final, rows
}

// TestJoinThatSendsWorkBackWaitsWhenItsShortBranchIsAsLong: docs reaches final as soon as plan
// reaches impl.
func (s *DAGExecutorTestSuite) TestJoinThatSendsWorkBackWaitsWhenItsShortBranchIsAsLong() {
	impl, review, final, rows := s.runSendBackJoin(false)

	s.Equal([]uuid.UUID{rows.row(impl, 1)}, rows.ranWith(impl))
	s.Equal([]uuid.UUID{rows.row(final, 1)}, rows.ranWith(final), "final runs once")
	order := rows.finishOrder()
	s.Less(indexOf(order, review), indexOf(order, final), "final waits for the approving review")
	s.Equal("completed", rows.finalRunStatus())
}

// TestJoinThatSendsWorkBackWaitsWhenItsShortBranchIsShorter: s reaches final before plan reaches impl.
func (s *DAGExecutorTestSuite) TestJoinThatSendsWorkBackWaitsWhenItsShortBranchIsShorter() {
	impl, review, final, rows := s.runSendBackJoin(true)

	s.Equal([]uuid.UUID{rows.row(impl, 1)}, rows.ranWith(impl))
	s.Equal([]uuid.UUID{rows.row(final, 1)}, rows.ranWith(final), "final runs once")
	order := rows.finishOrder()
	s.Less(indexOf(order, review), indexOf(order, final), "final waits for the approving review")
	s.Equal("completed", rows.finalRunStatus())
}

// TestEscalatedBranchHoldsTheJoinUntilTheSupervisorDecides: c escalates instead of completing into
// join, and the Supervisor routes back to c half an hour later. join waits for that decision rather
// than running without c and again after it.
func (s *DAGExecutorTestSuite) TestEscalatedBranchHoldsTheJoinUntilTheSupervisorDecides() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("start", entrypoint)
	a := g.node("a", "")
	b := g.node("b", "")
	c := g.node("c", "")
	join := g.node("join", "")
	supervisor := g.supervisor()
	g.edge(start, a)
	g.edge(start, b)
	g.edge(a, join)
	g.edge(b, c)
	g.edge(c, join)
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{b: time.Minute})
	execSupervisor := uuid.New()
	rows.preset[supervisor] = execSupervisor
	rows.decisions[rowKey{c, 1}] = "escalate"
	rows.decisions[rowKey{supervisor, 1}] = "route:c"
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+execSupervisor.String(), HumanDecisionSignal{
			NodeExecutionID: execSupervisor.String(),
			Decision:        "route:c",
		})
	}, 30*time.Minute)

	s.runDAG(runID)

	s.Equal([]int{1, 2}, rows.createAttempts(c), "the route runs c again")
	s.Equal([]int{1}, rows.createAttempts(join))
	s.Equal([]uuid.UUID{rows.row(join, 1)}, rows.ranWith(join), "join runs once")
	order := rows.finishOrder()
	s.Less(lastIndexOf(order, c), indexOf(order, join), "join waits for c's routed run")
	s.Equal("completed", rows.finalRunStatus())
}

// TestLateSupervisorDecisionStillHoldsTheJoin: c escalates, and the Supervisor times out unanswered
// an hour later; a completes into join in between. A late decision then routes back to c. Rebuilt
// from it, the Supervisor keeps its pass, so c's escalation stays undecided until the route and
// join waits for c's routed run rather than running without c and again after it.
func (s *DAGExecutorTestSuite) TestLateSupervisorDecisionStillHoldsTheJoin() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("start", entrypoint)
	a := g.node("a", "")
	b := g.node("b", "")
	c := g.node("c", "")
	join := g.node("join", "")
	supervisor := g.supervisor()
	g.edge(start, a)
	g.edge(start, b)
	g.edge(a, join)
	g.edge(b, c)
	g.edge(c, join)
	// a completes after c's escalation activated the Supervisor, so the late decision's rebuild
	// happens at a later completion count than the Supervisor's activation.
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{b: time.Minute, a: 10 * time.Minute})
	execSupervisor := uuid.New()
	rows.preset[supervisor] = execSupervisor
	rows.decisions[rowKey{c, 1}] = "escalate"
	rows.decisions[rowKey{supervisor, 2}] = "route:c"
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+execSupervisor.String(), HumanDecisionSignal{
			NodeExecutionID: execSupervisor.String(),
			Decision:        "route:c",
		})
	}, 2*time.Hour)

	s.runDAG(runID)

	s.Equal([]string{"human gate timed out after 3600s"}, rows.failures(rows.row(supervisor, 1)))
	s.Equal([]int{1, 2}, rows.createAttempts(supervisor), "the late decision rebuilds the Supervisor")
	s.Equal([]int{1, 2}, rows.createAttempts(c), "the route runs c again")
	s.Equal([]int{1}, rows.createAttempts(join))
	s.Equal([]uuid.UUID{rows.row(join, 1)}, rows.ranWith(join), "join runs once")
	order := rows.finishOrder()
	s.Less(lastIndexOf(order, c), indexOf(order, join), "join waits for c's routed run")
	s.Equal("completed", rows.finalRunStatus())
}

// TestLateArrivalLeavesAFailedJoinToItsOperator: join runs on a and c and fails. triage escalates,
// and the Supervisor routes back to c, whose completion reaches the failed join. That arrival
// creates nothing and fails nothing; retrying join runs it with both branches.
func (s *DAGExecutorTestSuite) TestLateArrivalLeavesAFailedJoinToItsOperator() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("start", entrypoint)
	a := g.node("a", "")
	c := g.node("c", "")
	triage := g.node("triage", "")
	join := g.node("join", "")
	supervisor := g.supervisor()
	g.edge(start, a)
	g.edge(start, c)
	g.edge(start, triage)
	g.edge(a, join)
	g.edge(c, join)
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{triage: 2 * time.Minute})
	rows.failing[rowKey{join, 1}] = true
	execSupervisor := uuid.New()
	rows.preset[supervisor] = execSupervisor
	rows.decisions[rowKey{triage, 1}] = "escalate"
	rows.decisions[rowKey{supervisor, 1}] = "route:c"
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+execSupervisor.String(), HumanDecisionSignal{
			NodeExecutionID: execSupervisor.String(),
			Decision:        "route:c",
		})
	}, 0)
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalRetryNode, RetryNodeSignal{TemplateNodeID: join.String()})
	}, time.Hour)

	s.runDAG(runID)

	s.Equal([]int{1, 2}, rows.createAttempts(c), "the route runs c again")
	s.Empty(rows.failures(rows.row(c, 2)), "c is not failed for join's failure")
	s.Equal([]int{1, 2}, rows.createAttempts(join), "only the operator's retry creates join again")
	s.Equal([]uuid.UUID{rows.row(join, 1), rows.row(join, 2)}, rows.ranWith(join))
	s.Contains(rows.runStatuses, "awaiting_retry")
	s.Equal("completed", rows.finalRunStatus())
}

// TestBranchesThatCanSendWorkBackToOneHeadComplete: x and y can each send h's work back to h, so
// both closing edges are back-edges into one head. Following those from a node that could itself be
// held would make nodes wait on each other; the run must still finish in order, every node once.
func (s *DAGExecutorTestSuite) TestBranchesThatCanSendWorkBackToOneHeadComplete() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("s", entrypoint)
	h := g.node("h", "")
	x := g.node("x", "")
	y := g.node("y", "")
	j := g.node("j", "")
	l := g.node("l", "")
	g.edge(start, h)
	g.edge(h, x)
	g.edge(h, y)
	g.sendBack(x, h, "redo")
	g.edgeOn(x, j, "done")
	g.sendBack(y, h, "redo")
	g.edgeOn(y, j, "done")
	g.edge(j, l)
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{y: time.Minute})
	rows.decisions[rowKey{x, 1}] = "done"
	rows.decisions[rowKey{y, 1}] = "done"

	s.runDAG(runID)

	for _, id := range []uuid.UUID{start, h, x, y, j, l} {
		s.Equal([]int{1}, rows.createAttempts(id))
	}
	order := rows.finishOrder()
	s.Less(indexOf(order, y), indexOf(order, j), "j waits for y")
	s.Equal("completed", rows.finalRunStatus())
}

// TestPendingJoinsThatCanSendWorkBackDoNotHoldEachOther: h takes x, so j1 runs on a and j2 on b,
// leaving c1 and c2. Either join could send the work back to h and on to c1 or c2, but counting a
// pending join as that way back would make each wait on the other.
func (s *DAGExecutorTestSuite) TestPendingJoinsThatCanSendWorkBackDoNotHoldEachOther() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("s", entrypoint)
	h := g.node("h", "")
	a := g.node("a", "")
	b := g.node("b", "")
	c1 := g.node("c1", "")
	c2 := g.node("c2", "")
	j1 := g.node("j1", "")
	j2 := g.node("j2", "")
	g.edge(start, h)
	g.edgeOn(h, a, "x")
	g.edgeOn(h, b, "x")
	g.edgeOn(h, c1, "y")
	g.edgeOn(h, c2, "y")
	g.edge(a, j1)
	g.edge(c1, j1)
	g.edge(b, j2)
	g.edge(c2, j2)
	g.sendBack(j1, h, "redo")
	g.sendBack(j2, h, "redo")
	g.endOn(j1, "no_decision")
	g.endOn(j2, "no_decision")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{b: time.Minute})
	rows.decisions[rowKey{h, 1}] = "x"

	s.runDAG(runID)

	s.Empty(rows.createAttempts(c1))
	s.Empty(rows.createAttempts(c2))
	s.Equal([]uuid.UUID{rows.row(j1, 1)}, rows.ranWith(j1))
	s.Equal([]uuid.UUID{rows.row(j2, 1)}, rows.ranWith(j2))
	s.Equal("completed", rows.finalRunStatus())
}

// TestFixerFedByReviewAndTestsHoldsTheJoin: fix takes review's change requests and test's failures,
// and returns to review. When review sends work to fix, fix still lacks test's input, yet nothing
// but fix's own way back can run test: join, pending on docs, must wait for merge.
func (s *DAGExecutorTestSuite) TestFixerFedByReviewAndTestsHoldsTheJoin() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("s", entrypoint)
	impl := g.node("impl", "")
	review := g.node("review", "")
	fix := g.node("fix", "")
	test := g.node("test", "")
	merge := g.node("merge", "")
	docs := g.node("docs", "")
	join := g.node("join", "")
	g.edge(start, impl)
	g.edge(start, docs)
	g.edge(impl, review)
	g.edgeOn(review, test, "approved")
	g.edgeOn(review, fix, "changes")
	g.edgeOn(test, merge, "passed")
	g.edgeOn(test, fix, "failed")
	g.sendBack(fix, review, "")
	g.edge(merge, join)
	g.edge(docs, join)
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{fix: time.Minute})
	rows.decisions[rowKey{review, 1}] = "changes"
	rows.decisions[rowKey{review, 2}] = "approved"
	rows.decisions[rowKey{test, 1}] = "passed"

	s.runDAG(runID)

	s.Equal([]int{1}, rows.createAttempts(join))
	s.Equal([]uuid.UUID{rows.row(join, 1)}, rows.ranWith(join), "join runs once")
	order := rows.finishOrder()
	s.Less(indexOf(order, merge), indexOf(order, join), "join waits for merge")
	s.Equal("completed", rows.finalRunStatus())
}

// TestJoinWhoseReviewOnlyApprovesWaitsForIt: final joins docs with review's approval and can send
// impl back, and review has no way back of its own. impl and final each alone break that loop, and
// final must still not be its head: it waits for review.
func (s *DAGExecutorTestSuite) TestJoinWhoseReviewOnlyApprovesWaitsForIt() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("s", entrypoint)
	plan := g.node("plan", "")
	impl := g.node("impl", "")
	review := g.node("review", "")
	docs := g.node("docs", "")
	final := g.node("final", "")
	g.edge(start, plan)
	g.edge(start, docs)
	g.edge(plan, impl)
	g.edge(impl, review)
	g.edgeOn(review, final, "approved")
	g.edge(docs, final)
	g.sendBack(final, impl, "revised")
	g.endOn(final, "approved")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{plan: time.Minute})
	rows.decisions[rowKey{review, 1}] = "approved"
	rows.decisions[rowKey{final, 1}] = "approved"

	s.runDAG(runID)

	s.Equal([]uuid.UUID{rows.row(final, 1)}, rows.ranWith(final), "final runs once")
	order := rows.finishOrder()
	s.Less(indexOf(order, review), indexOf(order, final), "final waits for the approving review")
	s.Equal("completed", rows.finalRunStatus())
}

// TestRestartWaitsForTheOtherReviewersVerdict: review and monitor both check impl's work and can
// each send it back. monitor restarts impl while review still runs, so impl's next pass waits for
// review's verdict rather than start and then refuse review's revision.
func (s *DAGExecutorTestSuite) TestRestartWaitsForTheOtherReviewersVerdict() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("s", entrypoint)
	impl := g.node("impl", "")
	review := g.node("review", "")
	monitor := g.node("monitor", "")
	g.edge(start, impl)
	g.edge(impl, review)
	g.edge(impl, monitor)
	g.sendBack(review, impl, "revise")
	g.sendBack(monitor, impl, "restart")
	g.endOn(review, "ok")
	g.endOn(monitor, "ok")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{review: time.Minute})
	rows.decisions[rowKey{monitor, 1}] = "restart"
	rows.decisions[rowKey{review, 1}] = "revise"
	rows.decisions[rowKey{review, 2}] = "ok"
	rows.decisions[rowKey{monitor, 2}] = "ok"

	s.runDAG(runID)

	s.Equal([]int{1, 2}, rows.createAttempts(impl), "impl runs once per round of verdicts")
	s.Empty(rows.failures(rows.row(review, 1)), "review's revision is not refused")
	order := rows.finishOrder()
	s.Less(indexOf(order, review), lastIndexOf(order, impl), "impl's second pass waits for review")
	s.Equal("completed", rows.finalRunStatus())
}

// TestRevisionWaitsForATestThatCanReplan: review and test both check impl. review sends impl back
// while test still runs, and test can send the work back to plan, ahead of impl. impl's next pass
// waits for test's verdict rather than start and then refuse plan's new output.
func (s *DAGExecutorTestSuite) TestRevisionWaitsForATestThatCanReplan() {
	g := &graphSpec{}
	runID := s.dagRunID()
	start := g.node("s", entrypoint)
	plan := g.node("plan", "")
	impl := g.node("impl", "")
	review := g.node("review", "")
	test := g.node("test", "")
	g.edge(start, plan)
	g.edge(plan, impl)
	g.edge(impl, review)
	g.edge(impl, test)
	g.sendBack(review, impl, "revise")
	g.sendBack(test, plan, "replan")
	g.endOn(review, "ok")
	g.endOn(test, "ok")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{test: time.Minute})
	rows.decisions[rowKey{review, 1}] = "revise"
	rows.decisions[rowKey{test, 1}] = "replan"
	rows.decisions[rowKey{review, 2}] = "ok"
	rows.decisions[rowKey{test, 2}] = "ok"

	s.runDAG(runID)

	s.Equal([]int{1, 2}, rows.createAttempts(plan), "test sends the work back to plan once")
	s.Equal([]int{1, 2}, rows.createAttempts(impl), "impl's revision and replan run as one pass")
	s.Empty(rows.failures(rows.row(plan, 2)), "plan's new output is not refused")
	order := rows.finishOrder()
	s.Less(indexOf(order, test), lastIndexOf(order, impl), "impl's second pass waits for test")
	s.Equal("completed", rows.finalRunStatus())
}

// routeAt has the Supervisor's pass decide decision at, signalled on that pass's execution as of then.
func (s *DAGExecutorTestSuite) routeAt(rows *nodeRows, hub uuid.UUID, iteration int, decision string, at time.Duration) {
	rows.decisions[rowKey{hub, iteration}] = decision
	s.env.RegisterDelayedCallback(func() {
		exec := rows.row(hub, iteration)
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+exec.String(), HumanDecisionSignal{
			NodeExecutionID: exec.String(), Decision: decision,
		})
	}, at)
}

// routedPastJoin is n0 → n2 → n3 → n4 beside a second entrypoint n1; n4 sends the work back to backTo
// on its first pass and ends the run on its second. n0 and n1 escalate, so the Supervisor routes n3 a
// minute in, then decides second three minutes in, while n3, held ten minutes, still runs.
type routedPastJoin struct {
	runID, n0, n1, n2, n3, n4, hub uuid.UUID
	rows                           *nodeRows
}

func (s *DAGExecutorTestSuite) newRoutedPastJoin(backTo, second string) routedPastJoin {
	g := &graphSpec{}
	p := routedPastJoin{runID: s.dagRunID()}
	p.n0 = g.node("n0", entrypoint)
	p.n1 = g.node("n1", entrypoint)
	p.n2 = g.node("n2", "")
	p.n3 = g.node("n3", "")
	p.n4 = g.node("n4", "")
	p.hub = g.supervisor()
	g.edge(p.n0, p.n2)
	g.edge(p.n2, p.n3)
	g.edge(p.n3, p.n4)
	g.sendBack(p.n4, map[string]uuid.UUID{"n0": p.n0, "n2": p.n2}[backTo], "back")
	g.endOn(p.n4, "done")
	p.rows = s.fakeNodeRows(p.runID, g.json(),
		map[uuid.UUID]time.Duration{p.n1: 2 * time.Minute, p.n3: 10 * time.Minute})
	p.rows.decisions[rowKey{p.n0, 1}] = "escalate"
	p.rows.decisions[rowKey{p.n1, 1}] = "escalate"
	p.rows.decisions[rowKey{p.n4, 1}] = "back"
	p.rows.decisions[rowKey{p.n4, 2}] = "done"
	s.routeAt(p.rows, p.hub, 1, "route:n3", time.Minute)
	s.routeAt(p.rows, p.hub, 2, second, 3*time.Minute)
	return p
}

// TestRouteDoesNotStartANodeWhileRoutedWorkPastItCanStillFeedIt: n3, routed, still runs when the
// Supervisor routes n2, and n3's work can come back to n2's input n0 through n4. n2 waits for it and
// runs once, on n0's second pass, rather than start and be replaced by it.
func (s *DAGExecutorTestSuite) TestRouteDoesNotStartANodeWhileRoutedWorkPastItCanStillFeedIt() {
	p := s.newRoutedPastJoin("n0", "route:n2")

	s.runDAG(p.runID)

	s.Equal([]int{1}, p.rows.createAttempts(p.n2), "n2 is created once")
	s.Equal([]uuid.UUID{p.rows.row(p.n2, 1)}, p.rows.ranWith(p.n2))
	order := p.rows.finishOrder()
	s.Less(lastIndexOf(order, p.n0), indexOf(order, p.n2), "n2 waits for n0's second pass")
	s.Equal("completed", p.rows.finalRunStatus())
}

// TestRouteDoesNotStartANodeWhileRoutedWorkPastItCanStillSendItWorkBack: the Supervisor routes n0,
// whose new pass reaches n2 while routed n3 still runs, and n3's work can come back to n2 through n4's
// send-back. n2 waits for n4 and runs once, after it, rather than start and be replaced by it.
func (s *DAGExecutorTestSuite) TestRouteDoesNotStartANodeWhileRoutedWorkPastItCanStillSendItWorkBack() {
	p := s.newRoutedPastJoin("n2", "route:n0")

	s.runDAG(p.runID)

	s.Equal([]int{1, 2}, p.rows.createAttempts(p.n0), "the route runs n0 again")
	s.Equal([]int{1}, p.rows.createAttempts(p.n2), "n2 is created once")
	s.Equal([]uuid.UUID{p.rows.row(p.n2, 1)}, p.rows.ranWith(p.n2))
	order := p.rows.finishOrder()
	s.Less(indexOf(order, p.n4), indexOf(order, p.n2), "n2 waits for n4's send-back")
	s.Equal("completed", p.rows.finalRunStatus())
}

// TestRoutedNodeWaitsForANodePastItReadyInTheSameInstant: routed p completes into x, which by then waits
// on routed e's escalation. The Supervisor decides it by routing n2, which makes x ready as n2 is routed,
// and x can send work back to n2's input n0: n2 waits for it and runs once, on n0's second pass. e is
// routed only once p runs: live work reaching x as p is routed would hold p, through x's way back.
func (s *DAGExecutorTestSuite) TestRoutedNodeWaitsForANodePastItReadyInTheSameInstant() {
	g := &graphSpec{}
	runID := s.dagRunID()
	n0 := g.node("n0", entrypoint)
	triage := g.node("triage", entrypoint)
	n2 := g.node("n2", "")
	p := g.node("p", "")
	e := g.node("e", "")
	x := g.node("x", "")
	hub := g.supervisor()
	g.edge(n0, n2)
	g.edge(n2, p)
	g.edge(p, x)
	g.edge(e, x)
	g.sendBack(x, n0, "back")
	g.endOn(x, "done")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{
		triage: 2 * time.Minute, p: 10 * time.Minute, n2: 10 * time.Minute})
	rows.decisions[rowKey{n0, 1}] = "escalate"
	rows.decisions[rowKey{triage, 1}] = "escalate"
	rows.decisions[rowKey{e, 1}] = "escalate"
	rows.decisions[rowKey{x, 1}] = "back"
	rows.decisions[rowKey{x, 2}] = "done"
	s.routeAt(rows, hub, 1, "route:p", time.Minute)
	s.routeAt(rows, hub, 2, "route:e", 3*time.Minute)
	s.routeAt(rows, hub, 3, "route:n2", 15*time.Minute)

	s.runDAG(runID)

	s.Equal([]int{1}, rows.createAttempts(n2), "n2 is created once")
	s.Equal([]uuid.UUID{rows.row(n2, 1)}, rows.ranWith(n2))
	order := rows.finishOrder()
	s.Less(indexOf(order, x), indexOf(order, n2), "n2 waits for x")
	s.Less(lastIndexOf(order, n0), indexOf(order, n2), "n2 waits for n0's second pass")
	s.Equal("completed", rows.finalRunStatus())
}

// TestFailedNodePastAJoinHoldsItUntilItsRetry: n0 → n2 → n3 → n4 → n5, n5 sending the work back to
// n0. Routed n3 completes into n4, which fails; the Supervisor then routes n2. n4's retry can still send
// work back to n0 through n5, so n2 waits while the run awaits it, then runs once, on n0's second pass.
func (s *DAGExecutorTestSuite) TestFailedNodePastAJoinHoldsItUntilItsRetry() {
	g := &graphSpec{}
	runID := s.dagRunID()
	n0 := g.node("n0", entrypoint)
	n1 := g.node("n1", entrypoint)
	n2 := g.node("n2", "")
	n3 := g.node("n3", "")
	n4 := g.node("n4", "")
	n5 := g.node("n5", "")
	hub := g.supervisor()
	g.edge(n0, n2)
	g.edge(n2, n3)
	g.edge(n3, n4)
	g.edge(n4, n5)
	g.sendBack(n5, n0, "back")
	g.endOn(n5, "done")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{n1: 2 * time.Minute})
	rows.decisions[rowKey{n0, 1}] = "escalate"
	rows.decisions[rowKey{n1, 1}] = "escalate"
	rows.failing[rowKey{n4, 1}] = true
	rows.decisions[rowKey{n5, 1}] = "back"
	rows.decisions[rowKey{n5, 2}] = "done"
	s.routeAt(rows, hub, 1, "route:n3", time.Minute)
	s.routeAt(rows, hub, 2, "route:n2", 3*time.Minute)
	var ranBeforeRetry []uuid.UUID
	s.env.RegisterDelayedCallback(func() { ranBeforeRetry = rows.ranWith(n2) }, 30*time.Minute)
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalRetryNode, RetryNodeSignal{TemplateNodeID: n4.String()})
	}, time.Hour)

	s.runDAG(runID)

	s.Empty(ranBeforeRetry, "n2 waits while n4 awaits its retry")
	s.Contains(rows.runStatuses, "awaiting_retry")
	s.Equal([]int{1}, rows.createAttempts(n2), "n2 is created once")
	s.Equal([]uuid.UUID{rows.row(n2, 1)}, rows.ranWith(n2))
	order := rows.finishOrder()
	s.Less(lastIndexOf(order, n0), indexOf(order, n2), "n2 waits for n0's second pass")
	s.Equal("completed", rows.finalRunStatus())
}

// TestJoinDoesNotWaitForRoutedWorkWhoseWayBackPassesThroughANodeWaitingOnIt: routed d still runs when
// the Supervisor routes n2, and d's work can come back to n0 only through w, which also waits on n2. That
// work reaches n2's next pass at the earliest, so n2 runs at once; its output replaces d's routed pass.
func (s *DAGExecutorTestSuite) TestJoinDoesNotWaitForRoutedWorkWhoseWayBackPassesThroughANodeWaitingOnIt() {
	g := &graphSpec{}
	runID := s.dagRunID()
	n0 := g.node("n0", entrypoint)
	n1 := g.node("n1", entrypoint)
	n2 := g.node("n2", "")
	d := g.node("d", "")
	w := g.node("w", "")
	hub := g.supervisor()
	g.edge(n0, n2)
	g.edge(n2, d)
	g.edge(n2, w)
	g.edge(d, w)
	g.sendBack(w, n0, "back")
	g.endOn(w, "done")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{n1: 2 * time.Minute, d: 10 * time.Minute})
	rows.decisions[rowKey{n0, 1}] = "escalate"
	rows.decisions[rowKey{n1, 1}] = "escalate"
	rows.decisions[rowKey{w, 1}] = "done"
	s.routeAt(rows, hub, 1, "route:d", time.Minute)
	s.routeAt(rows, hub, 2, "route:n2", 3*time.Minute)
	var n2RanBy5m []uuid.UUID
	s.env.RegisterDelayedCallback(func() { n2RanBy5m = rows.ranWith(n2) }, 5*time.Minute)

	s.runDAG(runID)

	s.Len(n2RanBy5m, 1, "n2 runs while routed d still runs")
	s.Equal([]int{1}, rows.createAttempts(n2), "n2 is created once")
	s.Equal([]int{1, 2}, rows.createAttempts(d), "n2's output replaces d's routed pass")
	s.Equal([]int{1}, rows.createAttempts(w))
	s.Len(rows.ranWith(w), 1, "w runs once")
	s.Equal("completed", rows.finalRunStatus())
}

// TestNodeDoesNotWaitForWorkThatCanReachOnlyItsNextPass: n1 → n3, and n3 can send work back to n2, but
// n3 also waits on n2 through n2 → n3. n1's work can reach n2 only after n2's current pass, so n2 runs
// while n1 is held, and every node runs once.
func (s *DAGExecutorTestSuite) TestNodeDoesNotWaitForWorkThatCanReachOnlyItsNextPass() {
	g := &graphSpec{}
	runID := s.dagRunID()
	n0 := g.node("n0", entrypoint)
	n1 := g.node("n1", entrypoint)
	n2 := g.node("n2", "")
	n3 := g.node("n3", "")
	g.edge(n0, n2)
	g.edge(n1, n3)
	g.edge(n2, n3)
	g.sendBack(n3, n2, "back")
	g.endOn(n3, "done")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{n1: 10 * time.Minute})
	rows.decisions[rowKey{n3, 1}] = "done"
	var n2RanBy5m []uuid.UUID
	s.env.RegisterDelayedCallback(func() { n2RanBy5m = rows.ranWith(n2) }, 5*time.Minute)

	s.runDAG(runID)

	s.Len(n2RanBy5m, 1, "n2 runs while n1 is held")
	for _, id := range []uuid.UUID{n0, n1, n2, n3} {
		s.Equal([]int{1}, rows.createAttempts(id))
	}
	s.Equal([]uuid.UUID{n0, n2, n1, n3}, rows.finishOrder())
	s.Equal("completed", rows.finalRunStatus())
}

// TestNodeDoesNotWaitForWorkThroughACompletedNodeThatWouldWaitOnIt: m has run on n2's and x's first
// passes. The Supervisor runs x again, then n2 while x still runs; x's work can come back to n0 only
// through m, whose next run waits on n2 again, so n2 runs at once.
func (s *DAGExecutorTestSuite) TestNodeDoesNotWaitForWorkThroughACompletedNodeThatWouldWaitOnIt() {
	g := &graphSpec{}
	runID := s.dagRunID()
	n0 := g.node("n0", entrypoint)
	x := g.node("x", entrypoint)
	t1 := g.node("t1", entrypoint)
	t2 := g.node("t2", entrypoint)
	n2 := g.node("n2", "")
	m := g.node("m", "")
	hub := g.supervisor()
	g.edge(n0, n2)
	g.edge(n2, m)
	g.edge(x, m)
	g.sendBack(m, n0, "back")
	g.endOn(m, "done")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{
		x: 10 * time.Minute, t1: 12 * time.Minute, t2: 14 * time.Minute})
	rows.decisions[rowKey{t1, 1}] = "escalate"
	rows.decisions[rowKey{t2, 1}] = "escalate"
	rows.decisions[rowKey{m, 1}] = "done"
	rows.decisions[rowKey{m, 2}] = "done"
	s.routeAt(rows, hub, 1, "route:x", 13*time.Minute)
	s.routeAt(rows, hub, 2, "route:n2", 15*time.Minute)
	var n2RanBy17m []uuid.UUID
	s.env.RegisterDelayedCallback(func() { n2RanBy17m = rows.ranWith(n2) }, 17*time.Minute)

	s.runDAG(runID)

	s.Len(n2RanBy17m, 2, "n2's routed pass runs while x still runs")
	s.Equal([]int{1, 2}, rows.createAttempts(n2))
	s.Equal([]int{1, 2}, rows.createAttempts(m))
	s.Equal("completed", rows.finalRunStatus())
}

// TestFailedNodeWhoseInputIsTheJoinDoesNotHoldIt: routed n3 fails while the Supervisor's routed n2
// waits for it. n3's retry would wait on n2, its input, so its work can reach only n2's next pass: n2
// runs without waiting for the retry, and runs again on the work the retry sends back.
func (s *DAGExecutorTestSuite) TestFailedNodeWhoseInputIsTheJoinDoesNotHoldIt() {
	p := s.newRoutedPastJoin("n0", "route:n2")
	p.rows.failing[rowKey{p.n3, 1}] = true
	var ranBeforeRetry []uuid.UUID
	s.env.RegisterDelayedCallback(func() { ranBeforeRetry = p.rows.ranWith(p.n2) }, 30*time.Minute)
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalRetryNode, RetryNodeSignal{TemplateNodeID: p.n3.String()})
	}, time.Hour)

	s.runDAG(p.runID)

	s.Len(ranBeforeRetry, 1, "n2 runs once n3 has failed")
	s.Contains(p.rows.runStatuses, "awaiting_retry")
	s.Equal([]int{1, 2}, p.rows.createAttempts(p.n2))
	s.Equal("completed", p.rows.finalRunStatus())
}

// TestRoutedEntrypointPastAJoinHoldsIt: j → e, where e is an entrypoint, and e → a, a able to send work
// back to j. The Supervisor routes j while a runs, then e on a's escalation. e starts at once, as an
// entrypoint does whatever its inputs, and its work can reach a, j's open send-back input: j waits and runs once.
func (s *DAGExecutorTestSuite) TestRoutedEntrypointPastAJoinHoldsIt() {
	g := &graphSpec{}
	runID := s.dagRunID()
	e := g.node("e", entrypoint)
	a := g.node("a", "")
	b := g.node("b", "")
	j := g.node("j", "")
	hub := g.supervisor()
	g.edge(e, a)
	g.edge(e, b)
	g.sendBack(a, j, "back")
	g.endOn(a, "done")
	g.endOn(b, "done")
	g.edge(j, e)
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{a: 10 * time.Minute})
	rows.decisions[rowKey{a, 1}] = "escalate"
	rows.decisions[rowKey{a, 2}] = "back"
	rows.decisions[rowKey{a, 3}] = "done"
	rows.decisions[rowKey{b, 1}] = "escalate"
	rows.decisions[rowKey{b, 2}] = "done"
	rows.decisions[rowKey{b, 3}] = "done"
	s.routeAt(rows, hub, 1, "route:j", time.Minute)
	s.routeAt(rows, hub, 2, "route:e", 12*time.Minute)

	s.runDAG(runID)

	s.Equal([]int{1}, rows.createAttempts(j), "j is created once")
	s.Equal([]uuid.UUID{rows.row(j, 1)}, rows.ranWith(j))
	var aFinished []int
	for i, id := range rows.finishOrder() {
		if id == a {
			aFinished = append(aFinished, i)
		}
	}
	s.Require().GreaterOrEqual(len(aFinished), 2, "a escalates, then sends work back")
	s.Less(aFinished[1], indexOf(rows.finishOrder(), j), "j runs after a's send-back")
	s.Equal("completed", rows.finalRunStatus())
}

// TestEntrypointPastAJoinThatWorkBesideItReachesHoldsTheJoin: n4, the one entrypoint, lies past n2, and n3,
// beside n2, feeds it too. n3's work reaches n4, which starts at once, as an entrypoint does whatever its
// inputs, and sends work back to n0, n2's open input: n2 waits for it and runs once, on n0's second pass.
func (s *DAGExecutorTestSuite) TestEntrypointPastAJoinThatWorkBesideItReachesHoldsTheJoin() {
	g := &graphSpec{}
	runID := s.dagRunID()
	n0 := g.node("n0", "")
	n1 := g.node("n1", "")
	n2 := g.node("n2", "")
	n3 := g.node("n3", "")
	n4 := g.node("n4", entrypoint)
	g.edgeOn(n0, n1, "f0")
	g.edgeOn(n0, n2, "f1")
	g.edge(n1, n2)
	g.edge(n1, n3)
	g.edge(n2, n4)
	g.edge(n3, n4)
	g.sendBack(n4, n0, "back")
	g.endOn(n4, "done")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{n2: 10 * time.Minute})
	rows.decisions[rowKey{n0, 1}] = "f0"
	rows.decisions[rowKey{n0, 2}] = "f1"
	rows.decisions[rowKey{n4, 1}] = "back"
	rows.decisions[rowKey{n4, 2}] = "back"
	rows.decisions[rowKey{n4, 3}] = "done"

	s.runDAG(runID)

	s.Equal([]int{1, 2}, rows.createAttempts(n0))
	s.Equal([]int{1}, rows.createAttempts(n2), "n2 is created once")
	s.Equal([]uuid.UUID{rows.row(n2, 1)}, rows.ranWith(n2))
	order := rows.finishOrder()
	s.Less(lastIndexOf(order, n0), indexOf(order, n2), "n2 waits for n0's second pass")
	s.Equal("completed", rows.finalRunStatus())
}

// TestRoutedNodeWaitsForWorkThroughAnEntrypointOnlyAnotherNodeFeeds: n3, the one entrypoint, is fed only by
// n2, and n4 joins it with n0 and can send work back to n0. The Supervisor routes n1, then n2, both lacking
// n0. n4 waits on n3, so it cannot hold n2, and n1 waits for n2's work to come back through n3 and n4.
func (s *DAGExecutorTestSuite) TestRoutedNodeWaitsForWorkThroughAnEntrypointOnlyAnotherNodeFeeds() {
	g := &graphSpec{}
	runID := s.dagRunID()
	n0 := g.node("n0", "")
	n1 := g.node("n1", "")
	n2 := g.node("n2", "")
	n3 := g.node("n3", entrypoint)
	n4 := g.node("n4", "")
	hub := g.supervisor()
	g.edge(n0, n1)
	g.edge(n0, n2)
	g.edge(n2, n3)
	g.edge(n0, n4)
	g.edge(n3, n4)
	g.sendBack(n4, n0, "back")
	g.endOn(n4, "done")
	rows := s.fakeNodeRows(runID, g.json(), map[uuid.UUID]time.Duration{n1: 10 * time.Minute, n2: 12 * time.Minute})
	rows.decisions[rowKey{n1, 1}] = "escalate"
	rows.decisions[rowKey{n2, 1}] = "escalate"
	rows.decisions[rowKey{n4, 1}] = "back"
	rows.decisions[rowKey{n4, 2}] = "back"
	rows.decisions[rowKey{n4, 3}] = "done"
	s.routeAt(rows, hub, 1, "route:n1", 11*time.Minute)
	s.routeAt(rows, hub, 2, "route:n2", 13*time.Minute)

	s.runDAG(runID)

	s.Equal([]int{1, 2}, rows.createAttempts(n1), "n1's routed pass is created once")
	s.Len(rows.ranWith(n1), 2)
	order := rows.finishOrder()
	s.Less(lastIndexOf(order, n0), lastIndexOf(order, n1), "n1's routed pass waits for n0's second pass")
	s.Equal("completed", rows.finalRunStatus())
}
