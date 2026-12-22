package workflow

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"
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

// GetPredecessorNodeIDs returns, in edge order, the distinct sources of nodeID's readiness edges.
// The Supervisor's escalate and re_route edges are left out: they reach every node, so gating on
// them would hold every node on a paged Supervisor and the Supervisor on every agent.
func GetPredecessorNodeIDs(snap *state.GraphRuntimeSnapshot, nodeID uuid.UUID) []uuid.UUID {
	var preds []uuid.UUID
	seen := make(map[uuid.UUID]bool)
	for _, edge := range readinessEdges(snap) {
		if edge.TargetNodeID == nodeID && !seen[edge.SourceNodeID] {
			preds = append(preds, edge.SourceNodeID)
			seen[edge.SourceNodeID] = true
		}
	}
	return preds
}

// FindReadyNodes returns, in snapshot order, the pending nodes of nodeStates that may start: an
// entrypoint always, any other node once joinRule has it wait for no predecessor.
func FindReadyNodes(snap *state.GraphRuntimeSnapshot, nodeStates map[uuid.UUID]*nodeTracker) []state.SnapshotNode {
	rule := newJoinRule(snap, nodeStates)
	var ready []state.SnapshotNode
	for _, node := range snap.Nodes {
		t, ok := nodeStates[node.TemplateNodeID]
		if ok && t.status == "pending" && (node.IsEntrypoint || !rule.waits(node.TemplateNodeID)) {
			ready = append(ready, node)
		}
	}
	return ready
}

// joinRule is the all-of readiness of one evaluation of a run's trackers: a node waits for each forward
// predecessor that has not completed into its current pass and can still run. See
// docs/decisions/2026-12-13---01-edges-declare-their-kind-and-a-node-waits-for-every-input-that-can-still-arrive.md.
type joinRule struct {
	snap      *state.GraphRuntimeSnapshot
	nodes     map[uuid.UUID]*nodeTracker
	forward   []state.SnapshotEdge
	readiness []state.SnapshotEdge
	// reached is every node a live node reaches over forward edges.
	reached map[uuid.UUID]bool
	// unheld lists the live nodes cannotBeHeld accepts, in snapshot order.
	unheld []uuid.UUID
	// entry marks the entrypoints, which start whatever their inputs.
	entry map[uuid.UUID]bool
	hub   *nodeTracker
	hubID uuid.UUID
}

func newJoinRule(snap *state.GraphRuntimeSnapshot, nodes map[uuid.UUID]*nodeTracker) *joinRule {
	r := &joinRule{snap: snap, nodes: nodes, forward: forwardEdges(snap), readiness: readinessEdges(snap),
		entry: map[uuid.UUID]bool{}}
	if hub, ok := FindRoutingHub(snap); ok {
		r.hubID, r.hub = hub.TemplateNodeID, nodes[hub.TemplateNodeID]
	}
	var live []uuid.UUID
	for _, node := range snap.Nodes {
		r.entry[node.TemplateNodeID] = node.IsEntrypoint
		if r.live(node.TemplateNodeID) {
			live = append(live, node.TemplateNodeID)
		}
	}
	for _, node := range snap.Nodes {
		if r.live(node.TemplateNodeID) && r.cannotBeHeld(node, live) {
			r.unheld = append(r.unheld, node.TemplateNodeID)
		}
	}
	r.reached = walk(live, r.forward, nil)
	return r
}

// live reports whether id can still run: activated and not completed, where a failed node awaits
// its retry and a quota-parked one stays running, or completed into an escalation the Supervisor
// has not decided yet, since its route may run the node again.
func (r *joinRule) live(id uuid.UUID) bool {
	t, ok := r.nodes[id]
	if !ok {
		return false
	}
	return t.status != "completed" || escalatesInto(t, r.hubID, r.hub)
}

// escalatesInto reports whether t's latest pass completed into an escalation that hub, the Supervisor's
// tracker, has not decided: its open pass began at or before that completion. A new pass of t replaces
// its tracker, so the escalation stops counting once t runs again, and the executor withdraws it.
func escalatesInto(t *nodeTracker, hubID uuid.UUID, hub *nodeTracker) bool {
	return hub != nil && hub.status != "completed" && t.status == "completed" &&
		t.completedAt >= hub.activatedAt && slices.Contains(t.firedTo, hubID)
}

// cannotBeHeld is the deadlock guard: a live node past readiness, an entrypoint, or a pending node waiting on no
// send-back predecessor past readiness whose lacking forward inputs no other live node, bar a pending one downstream
// of it, reaches without passing downstream. Readiness walks start only at these, so they never close a cycle of waits.
func (r *joinRule) cannotBeHeld(node state.SnapshotNode, live []uuid.UUID) bool {
	id := node.TemplateNodeID
	t := r.nodes[id]
	if t.status != "pending" || node.IsEntrypoint {
		return true
	}
	var open []uuid.UUID
	for _, edge := range r.forward {
		if edge.TargetNodeID == id && !completedInto(r.nodes[edge.SourceNodeID], id, t.activatedAt) {
			open = append(open, edge.SourceNodeID)
		}
	}
	if len(r.backEdgeBlockers(id, t)) > 0 {
		return false
	}
	if len(open) == 0 {
		return true
	}
	after := r.downstream(id)
	var others []uuid.UUID
	for _, other := range live {
		if other != id && !(after[other] && r.nodes[other].status == "pending") {
			others = append(others, other)
		}
	}
	reach := walk(others, r.readiness, after)
	for _, pred := range open {
		if reach[pred] {
			return false
		}
	}
	return true
}

// waits reports whether join must still wait for one of its predecessors.
func (r *joinRule) waits(join uuid.UUID) bool {
	return len(r.blockers(join)) > 0
}

// blockers lists the predecessors join waits for, none completed into its current pass: a forward one
// that a live node reaches over forward edges, or that revisitedFrom reaches; a send-back one past
// readiness, or one revisitedFrom's free walk reaches, whose work can still come into that pass.
func (r *joinRule) blockers(join uuid.UUID) []uuid.UUID {
	target, ok := r.nodes[join]
	if !ok {
		return nil
	}
	var open []uuid.UUID
	for _, edge := range r.forward {
		pred := edge.SourceNodeID
		if edge.TargetNodeID == join && !slices.Contains(open, pred) && !completedInto(r.nodes[pred], join, target.activatedAt) {
			open = append(open, pred)
		}
	}
	blockers := r.backEdgeBlockers(join, target)
	var sendBacks []uuid.UUID
	for _, edge := range r.readiness {
		pred := edge.SourceNodeID
		if edge.Kind == state.EdgeSendBack && edge.TargetNodeID == join && pred != join &&
			!slices.Contains(blockers, pred) && !slices.Contains(sendBacks, pred) &&
			!completedInto(r.nodes[pred], join, target.activatedAt) {
			sendBacks = append(sendBacks, pred)
		}
	}
	if len(open) == 0 && len(sendBacks) == 0 {
		return blockers
	}
	revisited, free := r.revisitedFrom(join)
	for _, pred := range open {
		if r.reached[pred] || revisited[pred] {
			blockers = append(blockers, pred)
		}
	}
	for _, pred := range sendBacks {
		if free[pred] {
			blockers = append(blockers, pred)
		}
	}
	return blockers
}

// revisitedFrom returns free, what the unheld nodes past readiness or ready after join reach from and through
// only nodes heldByPass leaves out, and revisited: free plus what the unheld nodes but pending ones downstream
// of join reach without entering a node downstream of it. Every free seed waits on no node or lies after join.
func (r *joinRule) revisitedFrom(join uuid.UUID) (revisited, free map[uuid.UUID]bool) {
	after, downstream := walk([]uuid.UUID{join}, r.forward, nil), r.downstream(join)
	held := r.heldByPass(join, after)
	var seeds, unbound []uuid.UUID
	for _, id := range r.unheld {
		if id == join {
			continue
		}
		pending := r.nodes[id].status == "pending"
		if !downstream[id] || !pending {
			seeds = append(seeds, id)
		}
		if (after[id] || !pending) && !held[id] {
			unbound = append(unbound, id)
		}
	}
	revisited = walk(seeds, r.readiness, downstream)
	free = walk(unbound, r.readiness, held)
	maps.Copy(revisited, free)
	return revisited, free
}

// downstream is id and every node after it that may wait on id's current pass: one with a forward input from
// one of them, but an entrypoint, which starts on any input, only when every input it has comes from them.
// Work reaching any other node after id, through an entrypoint fed from elsewhere, can come back to that pass.
func (r *joinRule) downstream(id uuid.UUID) map[uuid.UUID]bool {
	down := map[uuid.UUID]bool{id: true}
	for grown := true; grown; {
		grown = false
		for _, node := range r.snap.Nodes {
			if m := node.TemplateNodeID; !down[m] && r.fedFrom(m, down) {
				down[m], grown = true, true
			}
		}
	}
	return down
}

// fedFrom reports whether m has a forward input from set and, if m is an entrypoint, no input from elsewhere.
func (r *joinRule) fedFrom(m uuid.UUID, set map[uuid.UUID]bool) bool {
	fed := false
	for _, edge := range r.readiness {
		if edge.TargetNodeID != m {
			continue
		}
		if !set[edge.SourceNodeID] {
			if r.entry[m] {
				return false
			}
			continue
		}
		fed = fed || edge.Kind != state.EdgeSendBack
	}
	return fed
}

// heldByPass is join and every node after it whose next run awaitsHeld finds needing one of them: none of them
// runs again before join's current pass completes, so work passing through them reaches only join's next pass.
func (r *joinRule) heldByPass(join uuid.UUID, after map[uuid.UUID]bool) map[uuid.UUID]bool {
	held := map[uuid.UUID]bool{join: true}
	for grown := true; grown; {
		grown = false
		for _, node := range r.snap.Nodes {
			if id := node.TemplateNodeID; after[id] && !held[id] && r.awaitsHeld(id, held) {
				held[id], grown = true, true
			}
		}
	}
	return held
}

// awaitsHeld reports whether id's next run needs a node of held first: never while id runs or awaits a person;
// for an entrypoint, which starts on any input, only when completed or never activated with every input held;
// otherwise when a held forward input has not completed into its pending or failed pass, or its next, new pass.
func (r *joinRule) awaitsHeld(id uuid.UUID, held map[uuid.UUID]bool) bool {
	t, tracked := r.nodes[id]
	if tracked && (t.status == "running" || t.status == "awaiting_human") {
		return false
	}
	fresh := !tracked || t.status == "completed"
	if r.entry[id] {
		if !fresh {
			return false
		}
		fed := false
		for _, edge := range r.readiness {
			if edge.TargetNodeID == id {
				if !held[edge.SourceNodeID] {
					return false
				}
				fed = true
			}
		}
		return fed
	}
	for _, edge := range r.forward {
		if edge.TargetNodeID == id && held[edge.SourceNodeID] &&
			(fresh || !completedInto(r.nodes[edge.SourceNodeID], id, t.activatedAt)) {
			return true
		}
	}
	return false
}

// backEdgeBlockers lists, in edge order, the predecessors that feed join a send-back, have not
// completed into its current pass, and are past readiness: such a predecessor waits on nothing, so
// waiting on it cannot deadlock, while a pending one might be waiting on join.
func (r *joinRule) backEdgeBlockers(join uuid.UUID, target *nodeTracker) []uuid.UUID {
	var blockers []uuid.UUID
	for _, edge := range r.readiness {
		pred := edge.SourceNodeID
		if edge.Kind != state.EdgeSendBack || edge.TargetNodeID != join || pred == join || slices.Contains(blockers, pred) {
			continue
		}
		if t, ok := r.nodes[pred]; ok && t.status != "pending" && r.live(pred) &&
			!completedInto(t, join, target.activatedAt) {
			blockers = append(blockers, pred)
		}
	}
	return blockers
}

// stuckOn lists, in edge order, the predecessors a pending node waits on: one activated but not
// completed, or one blockers names.
func (r *joinRule) stuckOn(id uuid.UUID) []uuid.UUID {
	blockers := r.blockers(id)
	var preds []uuid.UUID
	for _, pred := range GetPredecessorNodeIDs(r.snap, id) {
		t, activated := r.nodes[pred]
		if pred != id && (activated && t.status != "completed" || slices.Contains(blockers, pred)) {
			preds = append(preds, pred)
		}
	}
	return preds
}

// pendingNodes lists, in snapshot order, every activated node still pending.
func pendingNodes(snap *state.GraphRuntimeSnapshot, nodes map[uuid.UUID]*nodeTracker) []uuid.UUID {
	var pending []uuid.UUID
	for _, node := range snap.Nodes {
		if t, ok := nodes[node.TemplateNodeID]; ok && t.status == "pending" {
			pending = append(pending, node.TemplateNodeID)
		}
	}
	return pending
}

// completedInto reports whether t completed with a decision that fired an edge into target, at or
// after target's pass was activated. A pass that routed elsewhere, such as a review sending its
// work back for revision, does not count.
func completedInto(t *nodeTracker, target uuid.UUID, activatedAt int) bool {
	if t == nil || t.status != "completed" || t.completedAt < activatedAt {
		return false
	}
	return slices.Contains(t.firedTo, target)
}

// walk marks seeds and every node they reach over edges, never entering a node in avoid.
func walk(seeds []uuid.UUID, edges []state.SnapshotEdge, avoid map[uuid.UUID]bool) map[uuid.UUID]bool {
	reached := make(map[uuid.UUID]bool)
	queue := append([]uuid.UUID(nil), seeds...)
	for _, id := range seeds {
		reached[id] = true
	}
	for len(queue) > 0 {
		from := queue[0]
		queue = queue[1:]
		for _, edge := range edges {
			if edge.SourceNodeID == from && !reached[edge.TargetNodeID] && !avoid[edge.TargetNodeID] {
				reached[edge.TargetNodeID] = true
				queue = append(queue, edge.TargetNodeID)
			}
		}
	}
	return reached
}

// EdgeState is what a run's trackers say of one template edge. It is reported for display only and
// never read back as run state.
type EdgeState string

const (
	EdgeArrived  EdgeState = "arrived"
	EdgeWontCome EdgeState = "wont_come"
	EdgeNotYet   EdgeState = "not_yet"
)

// DeriveEdgeStates gives every snapshot edge its state, by template edge id. An edge has arrived when
// its source's last completion fired it into the target's current pass. Otherwise it is not there yet
// while the readiness rule can still run its source, and won't come once nothing can.
func DeriveEdgeStates(snap *state.GraphRuntimeSnapshot, nodeStates map[uuid.UUID]*nodeTracker) map[uuid.UUID]EdgeState {
	rule := newJoinRule(snap, nodeStates)
	revisited := walk(rule.unheld, rule.readiness, nil)
	canRun := func(id uuid.UUID) bool { return rule.reached[id] || revisited[id] }
	states := make(map[uuid.UUID]EdgeState, len(snap.Edges))
	escalationCanCome := false
	for _, edge := range snap.Edges {
		if edge.Kind == state.EdgeReRoute {
			continue
		}
		states[edge.TemplateEdgeID] = edgeState(edge, nodeStates, canRun(edge.SourceNodeID))
		if edge.Kind == state.EdgeEscalate && states[edge.TemplateEdgeID] == EdgeNotYet {
			escalationCanCome = true
		}
	}
	// The readiness walks leave the Supervisor's edges out, so they never reach the Supervisor: a route
	// can still come while it runs, or while any escalation can still page it.
	for _, edge := range snap.Edges {
		if edge.Kind == state.EdgeReRoute {
			states[edge.TemplateEdgeID] = edgeState(edge, nodeStates, canRun(edge.SourceNodeID) || escalationCanCome)
		}
	}
	return states
}

func edgeState(edge state.SnapshotEdge, nodes map[uuid.UUID]*nodeTracker, canCome bool) EdgeState {
	switch {
	case arrived(edge, nodes):
		return EdgeArrived
	case canCome:
		return EdgeNotYet
	default:
		return EdgeWontCome
	}
}

// arrived reports whether edge's source completed firing it at or after its target's current pass
// was activated, and the target took that input in. End is never tracked, so an edge into it arrives
// once fired.
func arrived(edge state.SnapshotEdge, nodes map[uuid.UUID]*nodeTracker) bool {
	source, ok := nodes[edge.SourceNodeID]
	if !ok || source.status != "completed" || !slices.Contains(source.firedEdges, edge.TemplateEdgeID) {
		return false
	}
	target, tracked := nodes[edge.TargetNodeID]
	return !tracked ||
		source.completedAt >= target.activatedAt && !slices.Contains(target.dropped, edge.SourceNodeID)
}

// forwardEdges is snap's `forward` and `end` edges, the ones that carry work on. Template checks
// keep them acyclic; a cycle among them leaves its nodes waiting on each other.
func forwardEdges(snap *state.GraphRuntimeSnapshot) []state.SnapshotEdge {
	return edgesOfKind(snap, state.EdgeForward, state.EdgeEnd)
}

// readinessEdges is snap's `forward`, `send_back` and `end` edges. The Supervisor's `escalate` and
// `re_route` edges reach every node, so a walk over them would hold every node.
func readinessEdges(snap *state.GraphRuntimeSnapshot) []state.SnapshotEdge {
	return edgesOfKind(snap, state.EdgeForward, state.EdgeSendBack, state.EdgeEnd)
}

func edgesOfKind(snap *state.GraphRuntimeSnapshot, kinds ...state.EdgeKind) []state.SnapshotEdge {
	edges := make([]state.SnapshotEdge, 0, len(snap.Edges))
	for _, edge := range snap.Edges {
		if slices.Contains(kinds, edge.Kind) {
			edges = append(edges, edge)
		}
	}
	return edges
}

// RoutingHubKey marks the template's Supervisor: every AI node reaches it by an `escalate` edge,
// and it leaves by a `re_route` edge to each other node except End.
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

// firesReRouteInto reports whether a fired edge is a `re_route` edge from source into target: the
// Supervisor's route, the one arrival that runs a failed node again.
func firesReRouteInto(snap *state.GraphRuntimeSnapshot, source, target uuid.UUID, firedEdgeIDs []uuid.UUID) bool {
	for _, edge := range snap.Edges {
		if edge.Kind == state.EdgeReRoute && edge.SourceNodeID == source && edge.TargetNodeID == target &&
			slices.Contains(firedEdgeIDs, edge.TemplateEdgeID) {
			return true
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
