package workflow

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/google/uuid"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/state"
)

// ParseSnapshot deserializes a JSON graph runtime snapshot
func ParseSnapshot(snapshotJSON string) (*state.GraphRuntimeSnapshot, error) {
	var snap state.GraphRuntimeSnapshot
	if err := json.Unmarshal([]byte(snapshotJSON), &snap); err != nil {
		return nil, fmt.Errorf("parse graph runtime snapshot: %w", err)
	}
	return &snap, nil
}

// FindEntryNodes returns nodes explicitly marked as entrypoints
func FindEntryNodes(snap *state.GraphRuntimeSnapshot) []state.SnapshotNode {
	var entries []state.SnapshotNode
	for _, node := range snap.Nodes {
		if node.IsEntrypoint {
			entries = append(entries, node)
		}
	}
	return entries
}

// GetPredecessorNodeIDs returns source node IDs of all edges pointing to the given node, except
// the Supervisor's: they reach every node, so gating on them would hold every node on a paged
// Supervisor and the Supervisor on every agent.
func GetPredecessorNodeIDs(snap *state.GraphRuntimeSnapshot, nodeID uuid.UUID) []uuid.UUID {
	var preds []uuid.UUID
	seen := make(map[uuid.UUID]bool)
	for _, edge := range snap.Edges {
		if edge.Kind == state.EdgeEscalate || edge.Kind == state.EdgeReRoute {
			continue
		}
		if edge.TargetNodeID == nodeID && !seen[edge.SourceNodeID] {
			preds = append(preds, edge.SourceNodeID)
			seen[edge.SourceNodeID] = true
		}
	}
	return preds
}

// FindReadyNodes returns nodes that are pending and have all predecessors completed.
// nodeStates maps template_node_id -> status for all activated nodes in this run.
// forceReady names nodes activated by a Supervisor routing decision: they bypass the
// predecessor check entirely, because the human deliberately chose a target whose ordinary
// upstream may never have run (e.g. routing to Final Approval to skip a wedged Test node).
func FindReadyNodes(
	snap *state.GraphRuntimeSnapshot,
	nodeStates map[uuid.UUID]string,
	forceReady map[uuid.UUID]bool,
) []state.SnapshotNode {
	var ready []state.SnapshotNode
	for _, node := range snap.Nodes {
		status, exists := nodeStates[node.TemplateNodeID]
		if !exists || status != "pending" {
			continue
		}

		// Entrypoint nodes are always ready when pending (no predecessor check).
		// Force-ready nodes (Supervisor routing targets) skip the check for the same reason.
		if node.IsEntrypoint || forceReady[node.TemplateNodeID] {
			ready = append(ready, node)
			continue
		}

		preds := GetPredecessorNodeIDs(snap, node.TemplateNodeID)
		allCompleted := true
		for _, predID := range preds {
			// Self-edges are re-entry back-edges (e.g. spec_review --revised--> spec_review),
			// not gating dependencies. A node's own pending status must not block its own readiness.
			if predID == node.TemplateNodeID {
				continue
			}
			predStatus, predExists := nodeStates[predID]
			if predExists && predStatus != "completed" {
				allCompleted = false
				break
			}
		}

		if allCompleted {
			ready = append(ready, node)
		}
	}
	return ready
}

// RoutingHubKey marks the template's Supervisor: every AI node reaches it by an `escalate` edge,
// and it leaves by a `re_route` edge to each other node.
const RoutingHubKey = "routing_hub"

// EscalateDecision fires only the completing node's `escalate` edges.
const EscalateDecision = "escalate"

// FindRoutingHub returns the template's Supervisor node, if it declares one.
func FindRoutingHub(snap *state.GraphRuntimeSnapshot) (state.SnapshotNode, bool) {
	for _, node := range snap.Nodes {
		if node.ConfigOverrides == nil {
			continue
		}
		if hub, ok := node.ConfigOverrides[RoutingHubKey].(bool); ok && hub {
			return node, true
		}
	}
	return state.SnapshotNode{}, false
}

// EvaluateEdges evaluates outgoing edges for a completed node.
// Returns target node IDs to activate AND the template_edge IDs that fired —
// the latter is the source of truth the web UI uses to highlight traversed
// edges, so the rule lives here instead of being re-derived client-side.
// Rules:
//   - Decision `escalate` fires the node's `escalate` edges and nothing else; none is an error
//   - Otherwise only `forward`, `send_back`, `end` and `re_route` edges are considered:
//     unconditional ones always fire, conditional ones when the condition matches the
//     result (case-insensitive)
//   - Conditional edges present and none matched → error
//   - No such edges → empty lists, no error
//
// An End target is returned like any other; the caller never runs it.
func EvaluateEdges(
	snap *state.GraphRuntimeSnapshot,
	completedNodeID uuid.UUID,
	result string,
) (targets []uuid.UUID, firedEdgeIDs []uuid.UUID, err error) {
	if strings.EqualFold(result, EscalateDecision) {
		for _, edge := range snap.Edges {
			if edge.SourceNodeID == completedNodeID && edge.Kind == state.EdgeEscalate {
				targets = append(targets, edge.TargetNodeID)
				firedEdgeIDs = append(firedEdgeIDs, edge.TemplateEdgeID)
			}
		}
		if len(targets) == 0 {
			return nil, nil, fmt.Errorf("decision %q needs an escalate edge; this template declares no Supervisor", EscalateDecision)
		}
		return targets, firedEdgeIDs, nil
	}

	hasConditional := false
	for _, edge := range snap.Edges {
		if edge.SourceNodeID != completedNodeID {
			continue
		}
		switch edge.Kind {
		case state.EdgeForward, state.EdgeSendBack, state.EdgeEnd, state.EdgeReRoute:
		default:
			continue
		}
		if edge.Condition == nil {
			targets = append(targets, edge.TargetNodeID)
			firedEdgeIDs = append(firedEdgeIDs, edge.TemplateEdgeID)
			continue
		}
		hasConditional = true
		if strings.EqualFold(*edge.Condition, result) {
			targets = append(targets, edge.TargetNodeID)
			firedEdgeIDs = append(firedEdgeIDs, edge.TemplateEdgeID)
		}
	}

	if hasConditional && len(targets) == 0 {
		return nil, nil, fmt.Errorf("no matching edge for result: %s", result)
	}

	return targets, firedEdgeIDs, nil
}

// firesBlockedEnd reports whether a fired edge is an `end` edge on decision `blocked`, which ends
// the run blocked instead of completed. Edges are matched by id, so ids must be unique.
func firesBlockedEnd(snap *state.GraphRuntimeSnapshot, firedEdgeIDs []uuid.UUID) bool {
	for _, id := range firedEdgeIDs {
		for _, edge := range snap.Edges {
			if edge.TemplateEdgeID == id && edge.Kind == state.EdgeEnd &&
				edge.Condition != nil && strings.EqualFold(*edge.Condition, BlockedDecision) {
				return true
			}
		}
	}
	return false
}

// EndKey marks a template's End node: an edge into it finishes that path, and it never runs.
const EndKey = "end"

// IsEndNode reports whether node is End; only a JSON boolean true marks it.
func IsEndNode(node state.SnapshotNode) bool {
	end, ok := node.ConfigOverrides[EndKey].(bool)
	return ok && end
}

// BlockedDecision is the condition of the `end` edge that ends a run blocked.
const BlockedDecision = "blocked"

// UndeclaredKindMessage is the api-server's message for the same refusal, verbatim.
const UndeclaredKindMessage = "template version has edges without a declared kind; re-seed or re-save the template"

// HasUndeclaredEdges reports whether any edge has no kind. Such a snapshot cannot be routed:
// escalate, route and end decisions would all go unmatched.
func HasUndeclaredEdges(snap *state.GraphRuntimeSnapshot) bool {
	for _, edge := range snap.Edges {
		if edge.Kind == "" {
			return true
		}
	}
	return false
}

// GetNodeByID looks up a node in the snapshot by template_node_id
func GetNodeByID(snap *state.GraphRuntimeSnapshot, nodeID uuid.UUID) (state.SnapshotNode, bool) {
	for _, node := range snap.Nodes {
		if node.TemplateNodeID == nodeID {
			return node, true
		}
	}
	return state.SnapshotNode{}, false
}

// HasConditionalEdges reports whether the node has a conditional `forward`, `send_back` or `end`
// edge, i.e. whether its agent must decide. The Supervisor's edges are left out, or every AI node
// with a Supervisor would have to decide even with only unconditional edges.
func HasConditionalEdges(snap *state.GraphRuntimeSnapshot, nodeID uuid.UUID) bool {
	for _, edge := range snap.Edges {
		if edge.SourceNodeID != nodeID || edge.Condition == nil {
			continue
		}
		switch edge.Kind {
		case state.EdgeForward, state.EdgeSendBack, state.EdgeEnd:
			return true
		}
	}
	return false
}
