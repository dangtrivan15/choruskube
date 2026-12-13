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

func TestFindReadyNodes_AllPredecessorsCompleted(t *testing.T) {
	nodeA := makeNodeID()
	nodeB := makeNodeID()
	nodeC := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{
			{TemplateNodeID: nodeA, Label: "A"},
			{TemplateNodeID: nodeB, Label: "B"},
			{TemplateNodeID: nodeC, Label: "C"},
		},
		Edges: []state.SnapshotEdge{
			{SourceNodeID: nodeA, TargetNodeID: nodeC, Kind: state.EdgeForward},
			{SourceNodeID: nodeB, TargetNodeID: nodeC, Kind: state.EdgeForward},
		},
	}

	nodeStates := map[uuid.UUID]string{
		nodeA: "completed",
		nodeB: "completed",
		nodeC: "pending",
	}

	ready := FindReadyNodes(snap, nodeStates, nil)
	assert.Len(t, ready, 1)
	assert.Equal(t, nodeC, ready[0].TemplateNodeID)
}

func TestFindReadyNodes_NotAllPredecessorsCompleted(t *testing.T) {
	nodeA := makeNodeID()
	nodeB := makeNodeID()
	nodeC := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{
			{TemplateNodeID: nodeA, Label: "A"},
			{TemplateNodeID: nodeB, Label: "B"},
			{TemplateNodeID: nodeC, Label: "C"},
		},
		Edges: []state.SnapshotEdge{
			{SourceNodeID: nodeA, TargetNodeID: nodeC, Kind: state.EdgeForward},
			{SourceNodeID: nodeB, TargetNodeID: nodeC, Kind: state.EdgeForward},
		},
	}

	nodeStates := map[uuid.UUID]string{
		nodeA: "completed",
		nodeB: "running",
		nodeC: "pending",
	}

	ready := FindReadyNodes(snap, nodeStates, nil)
	assert.Len(t, ready, 0)
}

func TestFindReadyNodes_OnlyPendingNodesReturned(t *testing.T) {
	nodeA := makeNodeID()
	nodeB := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{
			{TemplateNodeID: nodeA, Label: "A"},
			{TemplateNodeID: nodeB, Label: "B"},
		},
		Edges: []state.SnapshotEdge{
			{SourceNodeID: nodeA, TargetNodeID: nodeB, Kind: state.EdgeForward},
		},
	}

	nodeStates := map[uuid.UUID]string{
		nodeA: "running",
		nodeB: "pending",
	}

	ready := FindReadyNodes(snap, nodeStates, nil)
	assert.Len(t, ready, 0)
}

func TestFindReadyNodes_SelfLoopDoesNotBlock(t *testing.T) {
	// Regression: v23 self-iterating reviews (spec_review / code_review) have a
	// `revised` self-loop. When the node is freshly activated as pending, it must
	// not gate on its own pending status.
	pred := makeNodeID()
	node := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{
			{TemplateNodeID: pred, Label: "pred"},
			{TemplateNodeID: node, Label: "loopy"},
		},
		Edges: []state.SnapshotEdge{
			{SourceNodeID: pred, TargetNodeID: node, Kind: state.EdgeForward},
			{SourceNodeID: node, TargetNodeID: node, Condition: strPtr("revised"), Kind: state.EdgeSendBack},
		},
	}

	nodeStates := map[uuid.UUID]string{
		pred: "completed",
		node: "pending",
	}

	ready := FindReadyNodes(snap, nodeStates, nil)
	assert.Len(t, ready, 1)
	assert.Equal(t, node, ready[0].TemplateNodeID)
}

func TestFindReadyNodes_SelfLoopStillGatedByOtherPredecessor(t *testing.T) {
	// Self-edges are ignored but real predecessors still gate readiness.
	predA := makeNodeID()
	predB := makeNodeID()
	node := makeNodeID()

	snap := &state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{
			{TemplateNodeID: predA, Label: "A"},
			{TemplateNodeID: predB, Label: "B"},
			{TemplateNodeID: node, Label: "loopy"},
		},
		Edges: []state.SnapshotEdge{
			{SourceNodeID: predA, TargetNodeID: node, Kind: state.EdgeForward},
			{SourceNodeID: predB, TargetNodeID: node, Kind: state.EdgeForward},
			{SourceNodeID: node, TargetNodeID: node, Condition: strPtr("revised"), Kind: state.EdgeSendBack},
		},
	}

	nodeStates := map[uuid.UUID]string{
		predA: "completed",
		predB: "running",
		node:  "pending",
	}

	ready := FindReadyNodes(snap, nodeStates, nil)
	assert.Len(t, ready, 0)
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

func TestFindReadyNodes_ForceReadySkipsPredecessorGating(t *testing.T) {
	snap, ai, target, _ := hubSnapshot(t)
	states := map[uuid.UUID]string{
		ai:     "running", // would normally block `target`
		target: "pending",
	}

	assert.Empty(t, FindReadyNodes(snap, states, nil))
	ready := FindReadyNodes(snap, states, map[uuid.UUID]bool{target: true})
	require.Len(t, ready, 1)
	assert.Equal(t, target, ready[0].TemplateNodeID)
}

// The Supervisor's edges reach every node; letting them gate would hold every node on a paged
// Supervisor, and the Supervisor on every agent.
func TestFindReadyNodesIsNotGatedBySupervisorEdges(t *testing.T) {
	snap, ai, target, hub := hubSnapshot(t)

	assert.Equal(t, []uuid.UUID{ai}, GetPredecessorNodeIDs(snap, target))
	assert.Empty(t, GetPredecessorNodeIDs(snap, hub))

	ready := FindReadyNodes(snap, map[uuid.UUID]string{ai: "running", hub: "pending"}, nil)
	require.Len(t, ready, 1)
	assert.Equal(t, hub, ready[0].TemplateNodeID)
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
