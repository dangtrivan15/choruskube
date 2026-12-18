package workflow

import (
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/state"
)

func makeNodeID() uuid.UUID   { return uuid.New() }
func strPtr(s string) *string { return &s }

func TestParseSnapshot(t *testing.T) {
	nodeID := uuid.New()
	json := `{"nodes":[{"templateNodeId":"` + nodeID.String() + `","label":"Test","executorType":"ai","timeoutSeconds":1800}],"edges":[]}`

	snap, err := ParseSnapshot(json)
	require.NoError(t, err)
	assert.Len(t, snap.Nodes, 1)
	assert.Equal(t, "Test", snap.Nodes[0].Label)
	assert.Len(t, snap.Edges, 0)
}

// TestParseSnapshot_TaskContext exercises the Java -> Go JSON contract for
// GraphRuntimeSnapshotResponse.TaskContext itself: a field-name typo on either
// side of the language boundary would silently zero-value SnapshotTaskContext
// instead of failing loudly, since there's no compile-time check across it.
func TestParseSnapshot_TaskContext(t *testing.T) {
	taskID := uuid.New()
	storyID := uuid.New()
	epicID := uuid.New()
	json := `{"nodes":[],"edges":[],"taskContext":{` +
		`"taskId":"` + taskID.String() + `",` +
		`"taskTitle":"Wire up task_context",` +
		`"storyId":"` + storyID.String() + `",` +
		`"storyTitle":"Agent identity threading",` +
		`"epicId":"` + epicID.String() + `",` +
		`"epicTitle":"Roadmap-aware agents"` +
		`}}`

	snap, err := ParseSnapshot(json)
	require.NoError(t, err)
	require.NotNil(t, snap.TaskContext)
	assert.Equal(t, taskID, snap.TaskContext.TaskID)
	assert.Equal(t, "Wire up task_context", snap.TaskContext.TaskTitle)
	require.NotNil(t, snap.TaskContext.StoryID)
	assert.Equal(t, storyID, *snap.TaskContext.StoryID)
	require.NotNil(t, snap.TaskContext.StoryTitle)
	assert.Equal(t, "Agent identity threading", *snap.TaskContext.StoryTitle)
	require.NotNil(t, snap.TaskContext.EpicID)
	assert.Equal(t, epicID, *snap.TaskContext.EpicID)
	require.NotNil(t, snap.TaskContext.EpicTitle)
	assert.Equal(t, "Roadmap-aware agents", *snap.TaskContext.EpicTitle)
}

// TestParseSnapshot_NoTaskContext confirms a manually-started run's snapshot
// (no taskContext key at all) leaves TaskContext nil rather than a zero-valued
// struct — the signal ExecuteAINodeFromSnapshot uses to omit config.json's
// task_context entirely.
func TestParseSnapshot_NoTaskContext(t *testing.T) {
	json := `{"nodes":[],"edges":[]}`

	snap, err := ParseSnapshot(json)
	require.NoError(t, err)
	assert.Nil(t, snap.TaskContext)
}

func TestFindEntryNodes(t *testing.T) {
	nodeA := makeNodeID()
	nodeB := makeNodeID()
	nodeC := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{
			{TemplateNodeID: nodeA, Label: "A", IsEntrypoint: true},
			{TemplateNodeID: nodeB, Label: "B"},
			{TemplateNodeID: nodeC, Label: "C"},
		},
		Edges: []state.SnapshotEdge{
			{SourceNodeID: nodeA, TargetNodeID: nodeB, Kind: state.EdgeForward},
			{SourceNodeID: nodeA, TargetNodeID: nodeC, Kind: state.EdgeForward},
		},
	}

	entries := FindEntryNodes(snap)
	assert.Len(t, entries, 1)
	assert.Equal(t, nodeA, entries[0].TemplateNodeID)
}

func TestFindEntryNodes_NoEntrypoints(t *testing.T) {
	nodeA := makeNodeID()
	nodeB := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{
			{TemplateNodeID: nodeA, Label: "A"},
			{TemplateNodeID: nodeB, Label: "B"},
		},
	}

	entries := FindEntryNodes(snap)
	assert.Len(t, entries, 0)
}

// --- GetPredecessorNodeIDs and FindReadyNodes ---

func TestGetPredecessorNodeIDs(t *testing.T) {
	nodeA := makeNodeID()
	nodeB := makeNodeID()
	nodeC := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{SourceNodeID: nodeA, TargetNodeID: nodeC, Kind: state.EdgeForward},
			{SourceNodeID: nodeB, TargetNodeID: nodeC, Kind: state.EdgeForward},
		},
	}

	preds := GetPredecessorNodeIDs(snap, nodeC)
	assert.Len(t, preds, 2)
	assert.Contains(t, preds, nodeA)
	assert.Contains(t, preds, nodeB)
}

func readyIDs(ready []state.SnapshotNode) []uuid.UUID {
	var ids []uuid.UUID
	for _, node := range ready {
		ids = append(ids, node.TemplateNodeID)
	}
	return ids
}

// An uneven join, start → a → join beside start → b → c → join: join waits while running b can still
// reach c, and runs once c completes into it.
func TestFindReadyNodesWaitsForAForwardInputThatCanStillArrive(t *testing.T) {
	start, a, b, c, join := makeNodeID(), makeNodeID(), makeNodeID(), makeNodeID(), makeNodeID()
	snap := &state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{
			{TemplateNodeID: start, Label: "start", IsEntrypoint: true},
			{TemplateNodeID: a, Label: "a"},
			{TemplateNodeID: b, Label: "b"},
			{TemplateNodeID: c, Label: "c"},
			{TemplateNodeID: join, Label: "join"},
		},
		Edges: []state.SnapshotEdge{
			{SourceNodeID: start, TargetNodeID: a, Kind: state.EdgeForward},
			{SourceNodeID: start, TargetNodeID: b, Kind: state.EdgeForward},
			{SourceNodeID: a, TargetNodeID: join, Kind: state.EdgeForward},
			{SourceNodeID: b, TargetNodeID: c, Kind: state.EdgeForward},
			{SourceNodeID: c, TargetNodeID: join, Kind: state.EdgeForward},
		},
	}
	nodes := map[uuid.UUID]*nodeTracker{
		start: {status: "completed", completedAt: 1, firedTo: []uuid.UUID{a, b}},
		a:     {status: "completed", activatedAt: 1, completedAt: 2, firedTo: []uuid.UUID{join}},
		b:     {status: "running", activatedAt: 1},
		join:  {status: "pending", activatedAt: 2},
	}

	assert.Empty(t, FindReadyNodes(snap, nodes), "b can still reach c, join's other input")

	nodes[b] = &nodeTracker{status: "completed", activatedAt: 1, completedAt: 3, firedTo: []uuid.UUID{c}}
	nodes[c] = &nodeTracker{status: "completed", activatedAt: 3, completedAt: 4, firedTo: []uuid.UUID{join}}
	assert.Equal(t, []uuid.UUID{join}, readyIDs(FindReadyNodes(snap, nodes)))
}

// join's forward inputs are a, which completed into it, and b, which completed elsewhere. x, which
// can send work back into join, is pending, and the Supervisor, pending, could route to b: neither
// holds join, nor anything else pending.
func TestFindReadyNodesIgnoresSendBackAndSupervisorEdges(t *testing.T) {
	a, b, join, x, hub := makeNodeID(), makeNodeID(), makeNodeID(), makeNodeID(), makeNodeID()
	snap := &state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{
			{TemplateNodeID: a, Label: "a", ExecutorType: "ai"},
			{TemplateNodeID: b, Label: "b", ExecutorType: "ai"},
			{TemplateNodeID: join, Label: "join", ExecutorType: "ai"},
			{TemplateNodeID: x, Label: "x", ExecutorType: "ai"},
			{TemplateNodeID: hub, Label: "supervisor", ExecutorType: "human",
				ConfigOverrides: map[string]interface{}{"routing_hub": true}},
		},
		Edges: []state.SnapshotEdge{
			{SourceNodeID: a, TargetNodeID: join, Kind: state.EdgeForward},
			{SourceNodeID: b, TargetNodeID: join, Condition: strPtr("yes"), Kind: state.EdgeForward},
			{SourceNodeID: x, TargetNodeID: join, Condition: strPtr("revise"), Kind: state.EdgeSendBack},
			{SourceNodeID: hub, TargetNodeID: b, Condition: strPtr("route:b"), Kind: state.EdgeReRoute},
			{SourceNodeID: hub, TargetNodeID: join, Condition: strPtr("route:join"), Kind: state.EdgeReRoute},
			{SourceNodeID: b, TargetNodeID: hub, Condition: strPtr("escalate"), Kind: state.EdgeEscalate},
		},
	}
	nodes := map[uuid.UUID]*nodeTracker{
		a:    {status: "completed", completedAt: 1, firedTo: []uuid.UUID{join}},
		b:    {status: "completed", completedAt: 2},
		join: {status: "pending", activatedAt: 1},
		x:    {status: "pending"},
		hub:  {status: "pending"},
	}

	assert.Equal(t, []uuid.UUID{join, x, hub}, readyIDs(FindReadyNodes(snap, nodes)))
}

// The first pass is done; the Supervisor has routed s, still running, then j, pending. s's work reaches x
// only, whose next run needs a, whose next run needs e, an entrypoint whose one input is j: it can reach only
// j's next pass, so j does not wait for p, which could send work back to it.
func TestFindReadyNodesDoesNotWaitForWorkThroughAnEntrypointOnlyTheJoinFeeds(t *testing.T) {
	e, a, s, b, x, p, j, hub := makeNodeID(), makeNodeID(), makeNodeID(), makeNodeID(), makeNodeID(),
		makeNodeID(), makeNodeID(), makeNodeID()
	fwd := func(from, to uuid.UUID) state.SnapshotEdge {
		return state.SnapshotEdge{SourceNodeID: from, TargetNodeID: to, Kind: state.EdgeForward}
	}
	snap := &state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{
			{TemplateNodeID: e, Label: "e", ExecutorType: "ai", IsEntrypoint: true},
			{TemplateNodeID: a, Label: "a", ExecutorType: "ai"},
			{TemplateNodeID: s, Label: "s", ExecutorType: "ai"},
			{TemplateNodeID: b, Label: "b", ExecutorType: "ai"},
			{TemplateNodeID: x, Label: "x", ExecutorType: "ai"},
			{TemplateNodeID: p, Label: "p", ExecutorType: "ai"},
			{TemplateNodeID: j, Label: "j", ExecutorType: "ai"},
			{TemplateNodeID: hub, Label: "supervisor", ExecutorType: "human",
				ConfigOverrides: map[string]interface{}{"routing_hub": true}},
		},
		Edges: []state.SnapshotEdge{
			fwd(e, a), fwd(e, s), fwd(e, b), fwd(a, x), fwd(s, x), fwd(x, p), fwd(j, e),
			{SourceNodeID: p, TargetNodeID: j, Condition: strPtr("back"), Kind: state.EdgeSendBack},
			{SourceNodeID: p, TargetNodeID: hub, Condition: strPtr("escalate"), Kind: state.EdgeEscalate},
			{SourceNodeID: b, TargetNodeID: hub, Condition: strPtr("escalate"), Kind: state.EdgeEscalate},
			{SourceNodeID: hub, TargetNodeID: s, Condition: strPtr("route:s"), Kind: state.EdgeReRoute},
			{SourceNodeID: hub, TargetNodeID: j, Condition: strPtr("route:j"), Kind: state.EdgeReRoute},
		},
	}
	nodes := map[uuid.UUID]*nodeTracker{
		e:   {status: "completed", completedAt: 1, firedTo: []uuid.UUID{a, s, b}},
		a:   {status: "completed", activatedAt: 1, completedAt: 2, firedTo: []uuid.UUID{x}},
		x:   {status: "completed", activatedAt: 2, completedAt: 4, firedTo: []uuid.UUID{p}},
		p:   {status: "completed", activatedAt: 4, completedAt: 5, firedTo: []uuid.UUID{hub}},
		s:   {status: "running", activatedAt: 6},
		b:   {status: "completed", activatedAt: 1, completedAt: 7, firedTo: []uuid.UUID{hub}},
		hub: {status: "completed", activatedAt: 7, completedAt: 8, firedTo: []uuid.UUID{j}},
		j:   {status: "pending", activatedAt: 8},
	}

	assert.Equal(t, []uuid.UUID{j}, readyIDs(FindReadyNodes(snap, nodes)))
}

// --- EvaluateEdges ---

func TestEvaluateEdges_UnconditionalAlwaysFires(t *testing.T) {
	nodeA := makeNodeID()
	nodeB := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{SourceNodeID: nodeA, TargetNodeID: nodeB, Condition: nil, Kind: state.EdgeForward},
		},
	}

	targets, firedEdgeIDs, err := EvaluateEdges(snap, nodeA, "anything")
	require.NoError(t, err)
	assert.Equal(t, []uuid.UUID{nodeB}, targets)
	assert.Equal(t, []uuid.UUID{snap.Edges[0].TemplateEdgeID}, firedEdgeIDs)
}

func TestEvaluateEdges_ConditionalMatchesCaseInsensitive(t *testing.T) {
	nodeA := makeNodeID()
	nodeB := makeNodeID()
	nodeC := makeNodeID()

	edgeAB := uuid.New()
	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{TemplateEdgeID: edgeAB, SourceNodeID: nodeA, TargetNodeID: nodeB, Condition: strPtr("approved"), Kind: state.EdgeForward},
			{TemplateEdgeID: uuid.New(), SourceNodeID: nodeA, TargetNodeID: nodeC, Condition: strPtr("rejected"), Kind: state.EdgeForward},
		},
	}

	targets, firedEdgeIDs, err := EvaluateEdges(snap, nodeA, "Approved")
	require.NoError(t, err)
	assert.Equal(t, []uuid.UUID{nodeB}, targets)
	assert.Equal(t, []uuid.UUID{edgeAB}, firedEdgeIDs)
}

func TestEvaluateEdges_MixedConditionalAndUnconditional(t *testing.T) {
	nodeA := makeNodeID()
	nodeB := makeNodeID()
	nodeC := makeNodeID()
	nodeLog := makeNodeID()

	edgeAB := uuid.New()
	edgeALog := uuid.New()
	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{TemplateEdgeID: edgeAB, SourceNodeID: nodeA, TargetNodeID: nodeB, Condition: strPtr("approved"), Kind: state.EdgeForward},
			{TemplateEdgeID: uuid.New(), SourceNodeID: nodeA, TargetNodeID: nodeC, Condition: strPtr("rejected"), Kind: state.EdgeForward},
			{TemplateEdgeID: edgeALog, SourceNodeID: nodeA, TargetNodeID: nodeLog, Condition: nil, Kind: state.EdgeForward},
		},
	}

	targets, firedEdgeIDs, err := EvaluateEdges(snap, nodeA, "approved")
	require.NoError(t, err)
	assert.Len(t, targets, 2)
	assert.Contains(t, targets, nodeB)
	assert.Contains(t, targets, nodeLog)
	assert.Len(t, firedEdgeIDs, 2)
	assert.Contains(t, firedEdgeIDs, edgeAB)
	assert.Contains(t, firedEdgeIDs, edgeALog)
}

func TestEvaluateEdges_NoMatchError(t *testing.T) {
	nodeA := makeNodeID()
	nodeB := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{SourceNodeID: nodeA, TargetNodeID: nodeB, Condition: strPtr("approved"), Kind: state.EdgeForward},
		},
	}

	_, _, err := EvaluateEdges(snap, nodeA, "needs_revision")
	require.Error(t, err)
	assert.Contains(t, err.Error(), "no matching edge for result: needs_revision")
}

func TestEvaluateEdges_NoEdgesIsTerminal(t *testing.T) {
	nodeA := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{},
	}

	targets, firedEdgeIDs, err := EvaluateEdges(snap, nodeA, "completed")
	require.NoError(t, err)
	assert.Empty(t, targets)
	assert.Empty(t, firedEdgeIDs)
}

// --- GetNodeByID ---

func TestGetNodeByID(t *testing.T) {
	nodeA := makeNodeID()
	nodeB := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{
			{TemplateNodeID: nodeA, Label: "A"},
			{TemplateNodeID: nodeB, Label: "B"},
		},
	}

	node, ok := GetNodeByID(snap, nodeA)
	assert.True(t, ok)
	assert.Equal(t, "A", node.Label)

	_, ok = GetNodeByID(snap, uuid.New())
	assert.False(t, ok)
}

// --- HasConditionalEdges ---

func TestHasConditionalEdges_WithConditional(t *testing.T) {
	nodeA := makeNodeID()
	nodeB := makeNodeID()
	nodeC := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{SourceNodeID: nodeA, TargetNodeID: nodeB, Condition: strPtr("approved"), Kind: state.EdgeForward},
			{SourceNodeID: nodeA, TargetNodeID: nodeC, Condition: strPtr("rejected"), Kind: state.EdgeForward},
		},
	}

	assert.True(t, HasConditionalEdges(snap, nodeA))
}

func TestHasConditionalEdges_OnlyUnconditional(t *testing.T) {
	nodeA := makeNodeID()
	nodeB := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{SourceNodeID: nodeA, TargetNodeID: nodeB, Condition: nil, Kind: state.EdgeForward},
		},
	}

	assert.False(t, HasConditionalEdges(snap, nodeA))
}

func TestHasConditionalEdges_NoEdges(t *testing.T) {
	nodeA := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{},
	}

	assert.False(t, HasConditionalEdges(snap, nodeA))
}

func TestHasConditionalEdges_MixedEdges(t *testing.T) {
	nodeA := makeNodeID()
	nodeB := makeNodeID()
	nodeC := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{SourceNodeID: nodeA, TargetNodeID: nodeB, Condition: strPtr("approved"), Kind: state.EdgeForward},
			{SourceNodeID: nodeA, TargetNodeID: nodeC, Condition: nil, Kind: state.EdgeForward},
		},
	}

	assert.True(t, HasConditionalEdges(snap, nodeA))
}

// --- Implement Node Test Bypass Routing ---

func TestEvaluateEdges_ImplementBypassRouting(t *testing.T) {
	implement := makeNodeID()
	test := makeNodeID()
	humanBypass := makeNodeID()
	codeReview := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{SourceNodeID: implement, TargetNodeID: test, Condition: strPtr("test"), Kind: state.EdgeForward},
			{SourceNodeID: implement, TargetNodeID: humanBypass, Condition: strPtr("request_test_bypass"), Kind: state.EdgeForward},
			{SourceNodeID: humanBypass, TargetNodeID: codeReview, Condition: strPtr("approved"), Kind: state.EdgeForward},
			{SourceNodeID: humanBypass, TargetNodeID: test, Condition: strPtr("rejected"), Kind: state.EdgeForward},
		},
	}

	// Normal path: "test" routes to Test node
	targets, _, err := EvaluateEdges(snap, implement, "test")
	require.NoError(t, err)
	assert.Equal(t, []uuid.UUID{test}, targets)

	// Bypass path: "request_test_bypass" routes to Test Bypass
	targets, _, err = EvaluateEdges(snap, implement, "request_test_bypass")
	require.NoError(t, err)
	assert.Equal(t, []uuid.UUID{humanBypass}, targets)

	// Human approves bypass: routes to Code Review
	targets, _, err = EvaluateEdges(snap, humanBypass, "approved")
	require.NoError(t, err)
	assert.Equal(t, []uuid.UUID{codeReview}, targets)

	// Human rejects bypass: routes to Test
	targets, _, err = EvaluateEdges(snap, humanBypass, "rejected")
	require.NoError(t, err)
	assert.Equal(t, []uuid.UUID{test}, targets)

	// Invalid decision from Implement: error
	_, _, err = EvaluateEdges(snap, implement, "skip")
	require.Error(t, err)
	assert.Contains(t, err.Error(), "no matching edge")
}

func TestHasConditionalEdges_ImplementWithBypass(t *testing.T) {
	implement := makeNodeID()
	test := makeNodeID()
	humanBypass := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{SourceNodeID: implement, TargetNodeID: test, Condition: strPtr("test"), Kind: state.EdgeForward},
			{SourceNodeID: implement, TargetNodeID: humanBypass, Condition: strPtr("request_test_bypass"), Kind: state.EdgeForward},
		},
	}

	assert.True(t, HasConditionalEdges(snap, implement))
}

// --- Supervisor: escalate and re_route edges ---

// hubSnapshot is code_review --approved--> final_approval, with the Supervisor's generated edges:
// code_review --escalate--> supervisor, and supervisor --route:<label>--> each other node.
func hubSnapshot(t *testing.T) (*state.GraphRuntimeSnapshot, uuid.UUID, uuid.UUID, uuid.UUID) {
	t.Helper()
	ai := uuid.New()
	target := uuid.New()
	hub := uuid.New()
	snap := &state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{
			{TemplateNodeID: ai, Label: "code_review", ExecutorType: "ai"},
			{TemplateNodeID: target, Label: "final_approval", ExecutorType: "human"},
			{TemplateNodeID: hub, Label: "supervisor", ExecutorType: "human",
				ConfigOverrides: map[string]interface{}{"routing_hub": true}},
		},
		Edges: []state.SnapshotEdge{
			{TemplateEdgeID: uuid.New(), SourceNodeID: ai, TargetNodeID: target, Condition: strPtr("approved"), Kind: state.EdgeForward},
			{TemplateEdgeID: uuid.New(), SourceNodeID: ai, TargetNodeID: hub, Condition: strPtr("escalate"), Kind: state.EdgeEscalate},
			{TemplateEdgeID: uuid.New(), SourceNodeID: hub, TargetNodeID: ai, Condition: strPtr("route:code_review"), Kind: state.EdgeReRoute},
			{TemplateEdgeID: uuid.New(), SourceNodeID: hub, TargetNodeID: target, Condition: strPtr("route:final_approval"), Kind: state.EdgeReRoute},
		},
	}
	return snap, ai, target, hub
}

// The Supervisor's edges reach every node; letting them gate would hold every node on a paged
// Supervisor, and the Supervisor on every agent.
func TestFindReadyNodesIsNotGatedBySupervisorEdges(t *testing.T) {
	snap, ai, target, hub := hubSnapshot(t)

	assert.Equal(t, []uuid.UUID{ai}, GetPredecessorNodeIDs(snap, target))
	assert.Empty(t, GetPredecessorNodeIDs(snap, hub))

	ready := FindReadyNodes(snap, map[uuid.UUID]*nodeTracker{ai: {status: "running"}, hub: {status: "pending"}})
	assert.Equal(t, []uuid.UUID{hub}, readyIDs(ready))
}

func TestEscalateFiresOnlyTheEscalateEdges(t *testing.T) {
	a, b, sup := makeNodeID(), makeNodeID(), makeNodeID()
	escalateEdge := uuid.New()
	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{TemplateEdgeID: uuid.New(), SourceNodeID: a, TargetNodeID: b, Kind: state.EdgeForward},
			{TemplateEdgeID: escalateEdge, SourceNodeID: a, TargetNodeID: sup, Condition: strPtr("escalate"), Kind: state.EdgeEscalate},
		},
	}

	targets, fired, err := EvaluateEdges(snap, a, "Escalate")
	require.NoError(t, err)
	assert.Equal(t, []uuid.UUID{sup}, targets)
	assert.Equal(t, []uuid.UUID{escalateEdge}, fired)

	targets, _, err = EvaluateEdges(snap, a, "")
	require.NoError(t, err)
	assert.Equal(t, []uuid.UUID{b}, targets, "an escalate edge never fires on any other decision")
}

func TestEscalateWithoutAnEscalateEdgeIsAnError(t *testing.T) {
	a, b := makeNodeID(), makeNodeID()
	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{SourceNodeID: a, TargetNodeID: b, Kind: state.EdgeForward},
		},
	}

	_, _, err := EvaluateEdges(snap, a, "escalate")
	require.Error(t, err)
	assert.Contains(t, err.Error(), "escalate")
}

func TestSupervisorRoutesThroughItsReRouteEdge(t *testing.T) {
	sup, a, b := makeNodeID(), makeNodeID(), makeNodeID()
	toB := uuid.New()
	snap := &state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{
			{TemplateNodeID: sup, Label: "supervisor", ExecutorType: "human",
				ConfigOverrides: map[string]interface{}{"routing_hub": true}},
			{TemplateNodeID: a, Label: "a"},
			{TemplateNodeID: b, Label: "b"},
		},
		Edges: []state.SnapshotEdge{
			{TemplateEdgeID: uuid.New(), SourceNodeID: sup, TargetNodeID: a, Condition: strPtr("route:a"), Kind: state.EdgeReRoute},
			{TemplateEdgeID: toB, SourceNodeID: sup, TargetNodeID: b, Condition: strPtr("route:b"), Kind: state.EdgeReRoute},
		},
	}

	targets, fired, err := EvaluateEdges(snap, sup, "ROUTE:b")
	require.NoError(t, err)
	assert.Equal(t, []uuid.UUID{b}, targets)
	assert.Equal(t, []uuid.UUID{toB}, fired)
}

func TestEndEdgeIsReturnedAsATarget(t *testing.T) {
	a, end := makeNodeID(), makeNodeID()
	toEnd := uuid.New()
	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{TemplateEdgeID: toEnd, SourceNodeID: a, TargetNodeID: end, Condition: strPtr("approved"), Kind: state.EdgeEnd},
		},
	}

	targets, fired, err := EvaluateEdges(snap, a, "approved")
	require.NoError(t, err)
	assert.Equal(t, []uuid.UUID{end}, targets)
	assert.Equal(t, []uuid.UUID{toEnd}, fired)
}

// An end edge is one more edge of the node's decision table: it matches only its own decision,
// case-insensitively, and leaves the node's other edges to theirs.
func TestEvaluateEdges_EndEdgeMatchesOnlyItsOwnDecision(t *testing.T) {
	gate, creator, end := makeNodeID(), makeNodeID(), makeNodeID()
	toEnd, toCreator := uuid.New(), uuid.New()
	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{TemplateEdgeID: toEnd, SourceNodeID: gate, TargetNodeID: end, Condition: strPtr("approved"), Kind: state.EdgeEnd},
			{TemplateEdgeID: toCreator, SourceNodeID: gate, TargetNodeID: creator, Condition: strPtr("rejected"), Kind: state.EdgeForward},
		},
	}

	targets, fired, err := EvaluateEdges(snap, gate, "Approved")
	require.NoError(t, err)
	assert.Equal(t, []uuid.UUID{end}, targets)
	assert.Equal(t, []uuid.UUID{toEnd}, fired)

	targets, fired, err = EvaluateEdges(snap, gate, "rejected")
	require.NoError(t, err)
	assert.Equal(t, []uuid.UUID{creator}, targets)
	assert.Equal(t, []uuid.UUID{toCreator}, fired)
}

func TestUnmatchedDecisionIsAnErrorEvenWithEndEdges(t *testing.T) {
	a, b, end := makeNodeID(), makeNodeID(), makeNodeID()
	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{SourceNodeID: a, TargetNodeID: end, Condition: strPtr("approved"), Kind: state.EdgeEnd},
			{SourceNodeID: a, TargetNodeID: end, Condition: strPtr("blocked"), Kind: state.EdgeEnd},
			{SourceNodeID: a, TargetNodeID: b, Condition: strPtr("rejected"), Kind: state.EdgeForward},
		},
	}

	_, _, err := EvaluateEdges(snap, a, "maybe")
	require.Error(t, err)
	assert.Contains(t, err.Error(), "no matching edge for result: maybe")
}

func TestHasConditionalEdgesIgnoresSupervisorEdges(t *testing.T) {
	a, b, sup := makeNodeID(), makeNodeID(), makeNodeID()
	snap := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{SourceNodeID: a, TargetNodeID: b, Kind: state.EdgeForward},
			{SourceNodeID: a, TargetNodeID: sup, Condition: strPtr("escalate"), Kind: state.EdgeEscalate},
			{SourceNodeID: sup, TargetNodeID: a, Condition: strPtr("route:a"), Kind: state.EdgeReRoute},
		},
	}

	assert.False(t, HasConditionalEdges(snap, a))
}

func TestHasConditionalEdgesCountsEndAndSendBackEdges(t *testing.T) {
	a, end := makeNodeID(), makeNodeID()
	endOnly := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{SourceNodeID: a, TargetNodeID: end, Condition: strPtr("approved"), Kind: state.EdgeEnd},
		},
	}
	sendBackOnly := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{SourceNodeID: a, TargetNodeID: a, Condition: strPtr("revised"), Kind: state.EdgeSendBack},
		},
	}

	assert.True(t, HasConditionalEdges(endOnly, a))
	assert.True(t, HasConditionalEdges(sendBackOnly, a))
}

func TestHasUndeclaredEdges(t *testing.T) {
	a, b := makeNodeID(), makeNodeID()
	declared := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{SourceNodeID: a, TargetNodeID: b, Kind: state.EdgeForward},
			{SourceNodeID: b, TargetNodeID: a, Condition: strPtr("rejected"), Kind: state.EdgeSendBack},
		},
	}
	undeclared := &state.GraphRuntimeSnapshot{
		Edges: []state.SnapshotEdge{
			{SourceNodeID: a, TargetNodeID: b, Kind: state.EdgeForward},
			{SourceNodeID: b, TargetNodeID: a, Condition: strPtr("rejected")},
		},
	}

	assert.False(t, HasUndeclaredEdges(declared))
	assert.True(t, HasUndeclaredEdges(undeclared))
	assert.False(t, HasUndeclaredEdges(&state.GraphRuntimeSnapshot{}))
}

func TestIsEndNodeNeedsAJSONTrue(t *testing.T) {
	assert.True(t, IsEndNode(state.SnapshotNode{ConfigOverrides: map[string]interface{}{"end": true}}))
	assert.False(t, IsEndNode(state.SnapshotNode{ConfigOverrides: map[string]interface{}{"end": "true"}}))
	assert.False(t, IsEndNode(state.SnapshotNode{ConfigOverrides: map[string]interface{}{"end": false}}))
	assert.False(t, IsEndNode(state.SnapshotNode{Label: "end"}))
}

// --- DeriveEdgeStates ---

// s fans out to a and b; a decided "left", so its edge to c fired and its edge to d never will. b is
// still running, so its edge to End can still come, and arrives once b completes: End has no pass.
func TestDeriveEdgeStatesArrivedNotYetWontCome(t *testing.T) {
	s, a, b, c, d, end := makeNodeID(), makeNodeID(), makeNodeID(), makeNodeID(), makeNodeID(), makeNodeID()
	sa, sb, ac, ad, bEnd := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	snap := &state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{
			{TemplateNodeID: s, Label: "s", IsEntrypoint: true},
			{TemplateNodeID: a, Label: "a"},
			{TemplateNodeID: b, Label: "b"},
			{TemplateNodeID: c, Label: "c"},
			{TemplateNodeID: d, Label: "d"},
			{TemplateNodeID: end, Label: "end", ConfigOverrides: map[string]interface{}{EndKey: true}},
		},
		Edges: []state.SnapshotEdge{
			{TemplateEdgeID: sa, SourceNodeID: s, TargetNodeID: a, Kind: state.EdgeForward},
			{TemplateEdgeID: sb, SourceNodeID: s, TargetNodeID: b, Kind: state.EdgeForward},
			{TemplateEdgeID: ac, SourceNodeID: a, TargetNodeID: c, Condition: strPtr("left"), Kind: state.EdgeForward},
			{TemplateEdgeID: ad, SourceNodeID: a, TargetNodeID: d, Condition: strPtr("right"), Kind: state.EdgeForward},
			{TemplateEdgeID: bEnd, SourceNodeID: b, TargetNodeID: end, Kind: state.EdgeEnd},
		},
	}
	nodes := map[uuid.UUID]*nodeTracker{
		s: {status: "completed", completedAt: 1, firedTo: []uuid.UUID{a, b}, firedEdges: []uuid.UUID{sa, sb}},
		a: {status: "completed", activatedAt: 1, completedAt: 2, firedTo: []uuid.UUID{c}, firedEdges: []uuid.UUID{ac}},
		b: {status: "running", activatedAt: 1},
		c: {status: "pending", activatedAt: 2},
	}

	assert.Equal(t, map[uuid.UUID]EdgeState{
		sa: EdgeArrived, sb: EdgeArrived, ac: EdgeArrived, ad: EdgeWontCome, bEnd: EdgeNotYet,
	}, DeriveEdgeStates(snap, nodes))

	nodes[b] = &nodeTracker{status: "completed", activatedAt: 1, completedAt: 3,
		firedTo: []uuid.UUID{end}, firedEdges: []uuid.UUID{bEnd}}
	assert.Equal(t, EdgeArrived, DeriveEdgeStates(snap, nodes)[bEnd])
}

// s completed into t's first pass; r then sent the work back, so t's current pass was activated after
// s's completion. s's edge fed an earlier pass, and nothing live can run s again.
func TestDeriveEdgeStatesTreatsAnEarlierPassAsNotArrived(t *testing.T) {
	s, tt, r, end := makeNodeID(), makeNodeID(), makeNodeID(), makeNodeID()
	st, tr, rt, rEnd := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	snap := &state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{
			{TemplateNodeID: s, Label: "s", IsEntrypoint: true},
			{TemplateNodeID: tt, Label: "t"},
			{TemplateNodeID: r, Label: "r"},
			{TemplateNodeID: end, Label: "end", ConfigOverrides: map[string]interface{}{EndKey: true}},
		},
		Edges: []state.SnapshotEdge{
			{TemplateEdgeID: st, SourceNodeID: s, TargetNodeID: tt, Kind: state.EdgeForward},
			{TemplateEdgeID: tr, SourceNodeID: tt, TargetNodeID: r, Kind: state.EdgeForward},
			{TemplateEdgeID: rt, SourceNodeID: r, TargetNodeID: tt, Condition: strPtr("revise"), Kind: state.EdgeSendBack},
			{TemplateEdgeID: rEnd, SourceNodeID: r, TargetNodeID: end, Condition: strPtr("done"), Kind: state.EdgeEnd},
		},
	}
	nodes := map[uuid.UUID]*nodeTracker{
		s:  {status: "completed", completedAt: 1, firedTo: []uuid.UUID{tt}, firedEdges: []uuid.UUID{st}},
		tt: {status: "pending", activatedAt: 3},
		r:  {status: "completed", activatedAt: 2, completedAt: 3, firedTo: []uuid.UUID{tt}, firedEdges: []uuid.UUID{rt}},
	}

	assert.Equal(t, map[uuid.UUID]EdgeState{
		st: EdgeWontCome, tr: EdgeNotYet, rt: EdgeArrived, rEnd: EdgeNotYet,
	}, DeriveEdgeStates(snap, nodes))
}

// p's second pass reached gate g while g's approval was being applied, so g kept its pass and
// dropped p's input: p's edge never arrived into the pass g decides on.
func TestDeriveEdgeStatesTreatsADroppedInputAsNotArrived(t *testing.T) {
	p, g, next := makeNodeID(), makeNodeID(), makeNodeID()
	pg, gNext := uuid.New(), uuid.New()
	snap := &state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{
			{TemplateNodeID: p, Label: "p", IsEntrypoint: true},
			{TemplateNodeID: g, Label: "g", ExecutorType: "human"},
			{TemplateNodeID: next, Label: "next"},
		},
		Edges: []state.SnapshotEdge{
			{TemplateEdgeID: pg, SourceNodeID: p, TargetNodeID: g, Kind: state.EdgeForward},
			{TemplateEdgeID: gNext, SourceNodeID: g, TargetNodeID: next, Condition: strPtr("approved"), Kind: state.EdgeForward},
		},
	}
	nodes := map[uuid.UUID]*nodeTracker{
		p: {status: "completed", activatedAt: 1, completedAt: 2, firedTo: []uuid.UUID{g}, firedEdges: []uuid.UUID{pg}},
		g: {status: "awaiting_human", activatedAt: 1},
	}
	assert.Equal(t, EdgeArrived, DeriveEdgeStates(snap, nodes)[pg], "taken in while g still waited")

	nodes[g].dropped = []uuid.UUID{p}
	assert.Equal(t, map[uuid.UUID]EdgeState{pg: EdgeWontCome, gNext: EdgeNotYet}, DeriveEdgeStates(snap, nodes))
}

// supervised is a --> b --> End with a Supervisor: a and b each escalate to it, and it routes to
// either.
type supervised struct {
	snap                           *state.GraphRuntimeSnapshot
	a, b, hub, end                 uuid.UUID
	ab, bEnd, aEsc, bEsc, toA, toB uuid.UUID
}

func newSupervised() supervised {
	s := supervised{a: makeNodeID(), b: makeNodeID(), hub: makeNodeID(), end: makeNodeID(),
		ab: uuid.New(), bEnd: uuid.New(), aEsc: uuid.New(), bEsc: uuid.New(), toA: uuid.New(), toB: uuid.New()}
	s.snap = &state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{
			{TemplateNodeID: s.a, Label: "a", ExecutorType: "ai", IsEntrypoint: true},
			{TemplateNodeID: s.b, Label: "b", ExecutorType: "ai"},
			{TemplateNodeID: s.hub, Label: "supervisor", ExecutorType: "human",
				ConfigOverrides: map[string]interface{}{RoutingHubKey: true}},
			{TemplateNodeID: s.end, Label: "end", ConfigOverrides: map[string]interface{}{EndKey: true}},
		},
		Edges: []state.SnapshotEdge{
			{TemplateEdgeID: s.ab, SourceNodeID: s.a, TargetNodeID: s.b, Kind: state.EdgeForward},
			{TemplateEdgeID: s.bEnd, SourceNodeID: s.b, TargetNodeID: s.end, Kind: state.EdgeEnd},
			{TemplateEdgeID: s.aEsc, SourceNodeID: s.a, TargetNodeID: s.hub, Condition: strPtr(EscalateDecision), Kind: state.EdgeEscalate},
			{TemplateEdgeID: s.bEsc, SourceNodeID: s.b, TargetNodeID: s.hub, Condition: strPtr(EscalateDecision), Kind: state.EdgeEscalate},
			{TemplateEdgeID: s.toA, SourceNodeID: s.hub, TargetNodeID: s.a, Condition: strPtr("route:a"), Kind: state.EdgeReRoute},
			{TemplateEdgeID: s.toB, SourceNodeID: s.hub, TargetNodeID: s.b, Condition: strPtr("route:b"), Kind: state.EdgeReRoute},
		},
	}
	return s
}

// a is running and the Supervisor was never paged: a can still escalate, so the Supervisor may still
// route anywhere. b has yet to run, so its escalation can still come too.
func TestDeriveEdgeStatesAnIdleSupervisorCanStillBePaged(t *testing.T) {
	s := newSupervised()
	nodes := map[uuid.UUID]*nodeTracker{s.a: {status: "running"}}

	assert.Equal(t, map[uuid.UUID]EdgeState{
		s.ab: EdgeNotYet, s.bEnd: EdgeNotYet, s.aEsc: EdgeNotYet, s.bEsc: EdgeNotYet, s.toA: EdgeNotYet, s.toB: EdgeNotYet,
	}, DeriveEdgeStates(s.snap, nodes))
}

// Every AI node completed without escalating: nothing can page the Supervisor any more.
func TestDeriveEdgeStatesNoEscalationLeftMeansNoRoute(t *testing.T) {
	s := newSupervised()
	nodes := map[uuid.UUID]*nodeTracker{
		s.a: {status: "completed", completedAt: 1, firedTo: []uuid.UUID{s.b}, firedEdges: []uuid.UUID{s.ab}},
		s.b: {status: "completed", activatedAt: 1, completedAt: 2, firedTo: []uuid.UUID{s.end}, firedEdges: []uuid.UUID{s.bEnd}},
	}

	assert.Equal(t, map[uuid.UUID]EdgeState{
		s.ab: EdgeArrived, s.bEnd: EdgeArrived, s.aEsc: EdgeWontCome, s.bEsc: EdgeWontCome, s.toA: EdgeWontCome, s.toB: EdgeWontCome,
	}, DeriveEdgeStates(s.snap, nodes))
}

// a escalated, and the Supervisor awaits its decision: the escalation arrived, and either route can
// still come.
func TestDeriveEdgeStatesAPagedSupervisorCanRouteAnywhere(t *testing.T) {
	s := newSupervised()
	nodes := map[uuid.UUID]*nodeTracker{
		s.a:   {status: "completed", completedAt: 1, firedTo: []uuid.UUID{s.hub}, firedEdges: []uuid.UUID{s.aEsc}},
		s.hub: {status: "awaiting_human", activatedAt: 1},
	}

	states := DeriveEdgeStates(s.snap, nodes)
	assert.Equal(t, EdgeArrived, states[s.aEsc])
	assert.Equal(t, EdgeNotYet, states[s.toA])
	assert.Equal(t, EdgeNotYet, states[s.toB])
}

// The Supervisor routed a's escalation to b. While b runs it can escalate again, so the route not
// taken can still come; once b completes without escalating, it can't.
func TestDeriveEdgeStatesARouteTakenLeavesTheOthersOnlyWhileAnEscalationCanCome(t *testing.T) {
	s := newSupervised()
	nodes := map[uuid.UUID]*nodeTracker{
		s.a:   {status: "completed", completedAt: 1, firedTo: []uuid.UUID{s.hub}, firedEdges: []uuid.UUID{s.aEsc}},
		s.hub: {status: "completed", activatedAt: 1, completedAt: 2, firedTo: []uuid.UUID{s.b}, firedEdges: []uuid.UUID{s.toB}},
		s.b:   {status: "running", activatedAt: 2},
	}

	states := DeriveEdgeStates(s.snap, nodes)
	assert.Equal(t, EdgeArrived, states[s.toB])
	assert.Equal(t, EdgeNotYet, states[s.bEsc])
	assert.Equal(t, EdgeNotYet, states[s.toA], "b can still escalate")

	nodes[s.b] = &nodeTracker{status: "completed", activatedAt: 2, completedAt: 3,
		firedTo: []uuid.UUID{s.end}, firedEdges: []uuid.UUID{s.bEnd}}
	assert.Equal(t, map[uuid.UUID]EdgeState{
		s.ab: EdgeWontCome, s.bEnd: EdgeArrived, s.aEsc: EdgeArrived, s.bEsc: EdgeWontCome, s.toA: EdgeWontCome, s.toB: EdgeArrived,
	}, DeriveEdgeStates(s.snap, nodes))
}
