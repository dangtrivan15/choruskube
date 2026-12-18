package workflow

import (
	"fmt"
	"maps"
	"math/bits"
	"os"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/state"
)

// The join rule's property sweep: its grammar, invariants and pending classes are described in
// docs/decisions/2026-12-13---01-edges-declare-their-kind-and-a-node-waits-for-every-input-that-can-still-arrive.md.

// simSweep is one sweep's bounds.
type simSweep struct {
	minNodes, maxNodes int
	maxBack            int
	// maxPasses bounds how many passes one node, the Supervisor included, may run; a path that needs
	// more is cut, not failed.
	maxPasses int
	// maxStates bounds the states explored per template; a template that needs more is reported.
	maxStates int
	// supervisor adds a Supervisor to every template: any node may escalate to it, and it routes to any node.
	supervisor bool
	// fedEntry sweeps, instead, the templates whose one entrypoint is a node with inputs, every node reachable
	// from it, as template validation allows: it starts with the run and whenever work reaches it, and n0 runs
	// only on work sent back to it.
	fedEntry bool
	// pendingOwnerDecision bounds the templates in each class an owner decision leaves open: more fails a
	// strict sweep and is logged by any other, fewer is logged so the bound can come down.
	pendingOwnerDecision map[string]int
}

// The Supervisor's CI sweep stops at 4 nodes, as at 5 it takes minutes; the large sweeps cover 5.
var ciSweeps = []simSweep{
	{minNodes: 3, maxNodes: 5, maxBack: 1, maxPasses: 2, maxStates: 20000,
		pendingOwnerDecision: map[string]int{classMissedMultiEntry: 0, classJoinRedelivered: 3232,
			classRoutePastJoin: 0, classStaleEscalation: 0, classRouted: 0}},
	{minNodes: 3, maxNodes: 4, maxBack: 1, maxPasses: 2, maxStates: 20000, supervisor: true,
		pendingOwnerDecision: map[string]int{classMissedMultiEntry: 0, classJoinRedelivered: 390,
			classRoutePastJoin: 0, classStaleEscalation: 0}},
	{minNodes: 3, maxNodes: 5, maxBack: 1, maxPasses: 2, maxStates: 20000, fedEntry: true,
		pendingOwnerDecision: map[string]int{classEntryPairStart: 2, classMissedMultiEntry: 0,
			classJoinRedelivered: 485, classRoutePastJoin: 0, classStaleEscalation: 0, classRouted: 0}},
	{minNodes: 3, maxNodes: 4, maxBack: 1, maxPasses: 2, maxStates: 20000, supervisor: true, fedEntry: true,
		pendingOwnerDecision: map[string]int{classEntryPairStart: 1, classMissedMultiEntry: 0,
			classJoinRedelivered: 31, classRoutePastJoin: 0, classStaleEscalation: 0}},
}

// largeSweeps run with CHORUSKUBE_JOIN_SWEEP=large; they take minutes, not seconds. One step past the
// Supervisor's bounds takes over an hour (5 nodes at 3 passes, or with 2 back-edges) or outgrows
// maxStates (4 nodes, 2 back-edges, 3 passes).
var largeSweeps = []simSweep{
	{minNodes: 3, maxNodes: 6, maxBack: 1, maxPasses: 3, maxStates: 200000},
	{minNodes: 3, maxNodes: 5, maxBack: 2, maxPasses: 2, maxStates: 200000},
	{minNodes: 3, maxNodes: 4, maxBack: 1, maxPasses: 3, maxStates: 200000, supervisor: true,
		pendingOwnerDecision: map[string]int{classRoutePastJoin: 0, classStaleEscalation: 0}},
	{minNodes: 3, maxNodes: 5, maxBack: 1, maxPasses: 2, maxStates: 200000, supervisor: true,
		pendingOwnerDecision: map[string]int{classRoutePastJoin: 0, classStaleEscalation: 0}},
	{minNodes: 3, maxNodes: 4, maxBack: 2, maxPasses: 2, maxStates: 200000, supervisor: true,
		pendingOwnerDecision: map[string]int{classRoutePastJoin: 0, classStaleEscalation: 0}},
	{minNodes: 3, maxNodes: 5, maxBack: 1, maxPasses: 2, maxStates: 200000, supervisor: true, fedEntry: true,
		pendingOwnerDecision: map[string]int{classEntryPairStart: 63, classMissedMultiEntry: 0,
			classRoutePastJoin: 0, classStaleEscalation: 0}},
}

type simBack struct {
	from, to int
	cond     bool
}

// simShape is one template of the grammar.
type simShape struct {
	n       int
	entries int
	// fedEntry, when not 0, is the one entrypoint, a node with inputs, in place of the first entries nodes.
	fedEntry   int
	preds      [][]int
	branch     []bool
	back       []simBack
	supervisor bool
}

func (sh simShape) String() string {
	var parts []string
	for i := 0; i < sh.n; i++ {
		for _, p := range sh.preds[i] {
			parts = append(parts, fmt.Sprintf("n%d>n%d", p, i))
		}
	}
	for _, b := range sh.back {
		kind := "back"
		if !b.cond {
			kind = "always"
		}
		parts = append(parts, fmt.Sprintf("n%d>n%d(%s)", b.from, b.to, kind))
	}
	var branches []string
	for i, br := range sh.branch {
		if br {
			branches = append(branches, fmt.Sprintf("n%d", i))
		}
	}
	supervisor := ""
	if sh.supervisor {
		supervisor = " supervisor"
	}
	entries := fmt.Sprintf("entries=%d", sh.entries)
	if sh.fedEntry > 0 {
		entries = fmt.Sprintf("entry=n%d", sh.fedEntry)
	}
	return fmt.Sprintf("%s edges=[%s] choosing=[%s]%s", entries, strings.Join(parts, " "),
		strings.Join(branches, " "), supervisor)
}

// isEntry reports whether node i is an entrypoint.
func (sh simShape) isEntry(i int) bool {
	if sh.fedEntry > 0 {
		return i == sh.fedEntry
	}
	return i < sh.entries
}

// reachable reports whether every node is reachable from an entrypoint, as validation requires of a template
// with one entrypoint; the grammar's input-less nodes are entrypoints otherwise, so it holds of every other shape.
func (sh simShape) reachable() bool {
	if sh.fedEntry == 0 {
		return true
	}
	snap, _ := sh.snapshot()
	reached := walk([]uuid.UUID{simID(sh.fedEntry)}, readinessEdges(snap), nil)
	for i := 0; i < sh.n; i++ {
		if !reached[simID(i)] {
			return false
		}
	}
	return true
}

func simID(i int) uuid.UUID {
	return uuid.UUID{0xc0, 0xde, 0, 0, 0, 0, 0x40, 0, 0x80, 0, 0, 0, 0, 0, 0, byte(i + 1)}
}

// hub is the Supervisor's index, or -1 without one.
func (sh simShape) hub() int {
	if sh.supervisor {
		return sh.n + 1
	}
	return -1
}

// snapshot builds the template, with each node's decisions. A node's "done" decision ends its path
// at End, simID(n), which is never tracked. The Supervisor, simID(n+1), is paged by an `escalate`
// edge from every node and decides a `re_route` edge to any of them, as the seeders store it.
func (sh simShape) snapshot() (*state.GraphRuntimeSnapshot, [][]string) {
	snap := &state.GraphRuntimeSnapshot{}
	succ := make([][]int, sh.n)
	for i := 0; i < sh.n; i++ {
		for _, p := range sh.preds[i] {
			succ[p] = append(succ[p], i)
		}
	}
	condBack := make([]bool, sh.n)
	for _, b := range sh.back {
		if b.cond {
			condBack[b.from] = true
		}
	}
	decisions := make([][]string, sh.n+2)
	for i := 0; i < sh.n; i++ {
		node := state.SnapshotNode{TemplateNodeID: simID(i), Label: fmt.Sprintf("n%d", i), ExecutorType: "ai",
			IsEntrypoint: sh.isEntry(i)}
		var labels []string
		for k, s := range succ[i] {
			edge := state.SnapshotEdge{SourceNodeID: simID(i), TargetNodeID: simID(s), Kind: state.EdgeForward}
			switch {
			case sh.branch[i]:
				label := fmt.Sprintf("f%d", k)
				edge.Condition = &label
				labels = append(labels, label)
			case condBack[i]:
				label := "fwd"
				edge.Condition = &label
				if k == 0 {
					labels = append(labels, label)
				}
			}
			snap.Edges = append(snap.Edges, edge)
		}
		for _, b := range sh.back {
			if b.from != i {
				continue
			}
			edge := state.SnapshotEdge{SourceNodeID: simID(i), TargetNodeID: simID(b.to), Kind: state.EdgeSendBack}
			if b.cond {
				label := fmt.Sprintf("back%d", b.to)
				edge.Condition = &label
				labels = append(labels, label)
			}
			snap.Edges = append(snap.Edges, edge)
		}
		if len(succ[i]) == 0 && condBack[i] {
			label := "done"
			snap.Edges = append(snap.Edges, state.SnapshotEdge{SourceNodeID: simID(i), TargetNodeID: simID(sh.n),
				Condition: &label, Kind: state.EdgeEnd})
			labels = append(labels, label)
		}
		if len(labels) == 0 {
			labels = []string{""}
		}
		decisions[i] = labels
		snap.Nodes = append(snap.Nodes, node)
	}
	snap.Nodes = append(snap.Nodes, state.SnapshotNode{TemplateNodeID: simID(sh.n), Label: "end", ExecutorType: "human",
		ConfigOverrides: map[string]interface{}{EndKey: true}})
	// The grammar's back candidates include edges into an earlier node that never reaches back: only
	// those on a cycle are loops, so only those are declared.
	for k, edge := range snap.Edges {
		if edge.Kind == state.EdgeSendBack && !walk([]uuid.UUID{edge.TargetNodeID}, snap.Edges, nil)[edge.SourceNodeID] {
			snap.Edges[k].Kind = state.EdgeForward
		}
	}
	if !sh.supervisor {
		return snap, decisions
	}
	hub := simID(sh.hub())
	snap.Nodes = append(snap.Nodes, state.SnapshotNode{TemplateNodeID: hub, Label: "supervisor", ExecutorType: "human",
		ConfigOverrides: map[string]interface{}{RoutingHubKey: true}})
	escalate := EscalateDecision
	for i := 0; i < sh.n; i++ {
		route := fmt.Sprintf("route:n%d", i)
		snap.Edges = append(snap.Edges,
			state.SnapshotEdge{SourceNodeID: simID(i), TargetNodeID: hub, Condition: &escalate, Kind: state.EdgeEscalate},
			state.SnapshotEdge{SourceNodeID: hub, TargetNodeID: simID(i), Condition: &route, Kind: state.EdgeReRoute})
		decisions[i] = append(decisions[i], escalate)
		decisions[sh.hub()] = append(decisions[sh.hub()], route)
	}
	return snap, decisions
}

// enumerateShapes calls emit with every template of n nodes; with fedEntry, with every one whose one
// entrypoint has inputs instead.
func enumerateShapes(n, maxBack int, fedEntry bool, emit func(simShape)) {
	for entries := 1; entries <= 2 && entries < n; entries++ {
		if fedEntry && entries > 1 {
			break
		}
		preds := make([][]int, n)
		var choosePreds func(j int)
		choosePreds = func(j int) {
			if j == n && fedEntry {
				for k := 1; k < n; k++ {
					enumerateBranchesAndBacks(n, entries, k, preds, maxBack, emit)
				}
				return
			}
			if j == n {
				enumerateBranchesAndBacks(n, entries, 0, preds, maxBack, emit)
				return
			}
			if j < entries {
				preds[j] = nil
				choosePreds(j + 1)
				return
			}
			for a := 0; a < j; a++ {
				preds[j] = []int{a}
				choosePreds(j + 1)
				for b := a + 1; b < j; b++ {
					preds[j] = []int{a, b}
					choosePreds(j + 1)
				}
			}
		}
		choosePreds(0)
	}
}

func enumerateBranchesAndBacks(n, entries, fedEntry int, preds [][]int, maxBack int, emit func(simShape)) {
	outs := make([]int, n)
	for i := 0; i < n; i++ {
		for _, p := range preds[i] {
			outs[p]++
		}
	}
	var forks []int
	for i := 0; i < n; i++ {
		if outs[i] >= 2 {
			forks = append(forks, i)
		}
	}
	var candidates []simBack
	for from := 0; from < n; from++ {
		for to := 0; to <= from; to++ {
			candidates = append(candidates, simBack{from, to, true}, simBack{from, to, false})
		}
	}
	for mask := 0; mask < 1<<len(forks); mask++ {
		branch := make([]bool, n)
		for k, f := range forks {
			branch[f] = mask&(1<<k) != 0
		}
		var chooseBacks func(start int, chosen []simBack)
		chooseBacks = func(start int, chosen []simBack) {
			sh := simShape{n: n, entries: entries, fedEntry: fedEntry, preds: clonePreds(preds), branch: branch,
				back: append([]simBack(nil), chosen...)}
			if !sh.loopsForever() && sh.reachable() {
				emit(sh)
			}
			if len(chosen) == maxBack {
				return
			}
			for k := start; k < len(candidates); k++ {
				c := candidates[k]
				dup := false
				for _, b := range chosen {
					dup = dup || (b.from == c.from && b.to == c.to)
				}
				if !dup {
					chooseBacks(k+1, append(chosen, c))
				}
			}
		}
		chooseBacks(0, nil)
	}
}

// loopsForever reports whether some cycle has no decision on it, so a run that enters it never ends.
func (sh simShape) loopsForever() bool {
	snap, _ := sh.snapshot()
	var always []state.SnapshotEdge
	for _, edge := range snap.Edges {
		if edge.Condition == nil {
			always = append(always, edge)
		}
	}
	for _, node := range snap.Nodes {
		var next []uuid.UUID
		for _, edge := range always {
			if edge.SourceNodeID == node.TemplateNodeID {
				next = append(next, edge.TargetNodeID)
			}
		}
		if walk(next, always, nil)[node.TemplateNodeID] {
			return true
		}
	}
	return false
}

func clonePreds(preds [][]int) [][]int {
	out := make([][]int, len(preds))
	for i, p := range preds {
		out[i] = append([]int(nil), p...)
	}
	return out
}

// Why a run broke an invariant. A late arrival either starts the node again or, while it still runs,
// replaces its running pass; both count. A path ends where the workflow would stop.
const (
	classStuck  = "stuck: a node pending, none ready, none running"
	classMissed = "a node ran without a predecessor that could still reach it, which then arrived"
	// The two below wait on an owner decision; the sweep bounds them so they cannot grow unseen.
	classMissedMultiEntry = "the same, in a loop entered at several nodes, whose send-back the graph does not name"
	classJoinRedelivered  = "a join ran again because a predecessor that had completed into it ran again"
	// Not a broken promise: a node with one input runs again when its input does.
	classInputRedelivered = "a one-input node ran again because its input ran again"
	// Counted apart, not broken promises: an arrival into a running node replaces the running pass, and
	// the rule waits for no route, so a node a route ran again, directly or through the work of a route
	// its pass could not foresee, breaks none.
	classCollision = "replaced: work reached a node still running"
	classRouted    = "routed: the Supervisor's route, or work it caused, ran a node again"
	// Work descended from any route reached a join or a node past it, and the rule took a node past the
	// join for one of the join's own passes, so the join ran without the input that node then fed back.
	// Only a route meeting a join fed by a loop.
	classRoutePastJoin = "work descended from a route reached a join or a node past it; the join ran without what a node past it fed back"
	// A node escalated, then ran again; the rule stopped holding for it, and the Supervisor's route on
	// the old escalation fed a join back through a loop. Only a route meeting a join fed by a loop.
	classStaleEscalation = "a join ran while a node's earlier escalation was undecided, whose route then fed it"
	// Two nodes before an entrypoint with two inputs, neither after the other, each lacked an input the other's work
	// could bring back through it; the deadlock guard saw each could hold the other, held neither, both started together.
	// Older rules started both too, as seeds, missing that hold; an owner decision leaves it open.
	classEntryPairStart = "two nodes feeding one entrypoint both started without an input either's work could bring back through it"
	// Informational: the Supervisor's open pass still answered another escalation when this one was withdrawn,
	// and then routed its node anyway.
	classRoutedWithdrawn = "routed: the Supervisor routed a node whose escalation it answered had been withdrawn"
)

// simExample is one broken invariant, with the events that led to it.
type simExample struct {
	shape  simShape
	events []string
}

type simRun struct {
	shape      simShape
	snap       *state.GraphRuntimeSnapshot
	decisions  [][]string
	multiEntry bool
	// entryPairs is the sole entrypoint when it has two or more forward inputs; inputs is, per node, its forward inputs.
	entryPairs uint64
	inputs     []uint64
	// tracked is every node that runs, by index: the template's nodes, then the Supervisor.
	tracked []int
	// reaches is, per node, the nodes a path of readiness edges leads to from it; after, of forward edges.
	reaches []uint64
	after   []uint64
	sweep   simSweep
	seen    map[string]bool
	states  int
	found   map[string]simExample
	capped  bool
}

// simState is the workflow's bookkeeping for one path: trackers, the completion count, and per node
// the nodes whose latest pass its current pass follows from, the predecessors that had completed
// into its pass when it started, and the nodes whose completions fired into its current pass.
//
// A pass foresees only a route back to a node whose escalation was undecided when it started: that is
// escalation liveness. So the state also keeps the nodes a route activated or whose work follows from
// a route, the undecided escalations, and per node what its latest pass foresaw and what it did not.
type simState struct {
	nodes       map[uuid.UUID]*nodeTracker
	follows     []uint64
	startedWith []uint64
	// firedWith is, per node, what its latest completed pass had started with. startedAlong is, per node, the
	// nodes started in the same step as its latest pass, and firedAlong those of its latest completed pass.
	firedWith                []uint64
	startedAlong, firedAlong []uint64
	arrived                  []uint64
	routed                   uint64
	viaRoute                 uint64
	escalated                uint64
	// foresaw are the undecided escalations the rule held for at the node's latest start, and staleSeen
	// those of nodes that had run again since. unforeseen, stale and pastJoin are the nodes whose work
	// follows from a route it did not foresee, from a stale one, or from a node past it it did not cause.
	foresaw    []uint64
	staleSeen  []uint64
	unforeseen []uint64
	stale      []uint64
	pastJoin   []uint64
	// withdrawn are the nodes whose escalation was withdrawn, as they ran again, while the Supervisor's open
	// pass still answered another.
	withdrawn   uint64
	completions int
	events      *simEvent
}

// simEvent is one step of a path, linked to the step before it, so states share their history.
type simEvent struct {
	prev *simEvent
	text string
}

func (s *simState) log(text string) {
	s.events = &simEvent{prev: s.events, text: text}
}

// clone shares the trackers, so a state replaces a tracker it changes instead of writing to it.
func (s *simState) clone() *simState {
	return &simState{nodes: maps.Clone(s.nodes), follows: slices.Clone(s.follows),
		startedWith: slices.Clone(s.startedWith), firedWith: slices.Clone(s.firedWith),
		startedAlong: slices.Clone(s.startedAlong), firedAlong: slices.Clone(s.firedAlong), arrived: slices.Clone(s.arrived),
		routed: s.routed, viaRoute: s.viaRoute, escalated: s.escalated, foresaw: slices.Clone(s.foresaw),
		staleSeen: slices.Clone(s.staleSeen), unforeseen: slices.Clone(s.unforeseen), stale: slices.Clone(s.stale),
		pastJoin: slices.Clone(s.pastJoin), withdrawn: s.withdrawn, completions: s.completions, events: s.events}
}

func (r *simRun) record(class string, s *simState) {
	if _, ok := r.found[class]; ok {
		return
	}
	var events []string
	for e := s.events; e != nil; e = e.prev {
		events = append(events, e.text)
	}
	slices.Reverse(events)
	r.found[class] = simExample{shape: r.shape, events: events}
}

// key is everything the rule and the invariants read from a state, so equal keys explore alike.
func (r *simRun) key(s *simState) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%x:%x:%x:%x|", s.routed, s.viaRoute, s.escalated, s.withdrawn)
	for _, i := range r.tracked {
		t, ok := s.nodes[simID(i)]
		if !ok {
			b.WriteString("-|")
			continue
		}
		fmt.Fprintf(&b, "%s%d:%x:%x:%x:%x:%x:%x:%x:%x:", t.status, t.iteration, s.follows[i], s.startedWith[i],
			s.arrived[i], s.foresaw[i], s.staleSeen[i], s.unforeseen[i], s.stale[i], s.pastJoin[i])
		if r.entryPairs != 0 {
			fmt.Fprintf(&b, "%x:%x:%x:", s.firedWith[i], s.startedAlong[i], s.firedAlong[i])
		}
		for _, j := range r.tracked {
			if target, ok := s.nodes[simID(j)]; ok && completedInto(t, simID(j), target.activatedAt) {
				fmt.Fprintf(&b, "%d,", j)
			}
		}
		b.WriteString("|")
	}
	return b.String()
}

func (r *simRun) explore(s *simState) {
	if r.capped {
		return
	}
	var ready []int
	var readyBits uint64
	for _, node := range FindReadyNodes(r.snap, s.nodes) {
		ready = append(ready, nodeIndex(node.TemplateNodeID))
		readyBits |= 1 << nodeIndex(node.TemplateNodeID)
	}
	for _, i := range ready {
		t := new(nodeTracker)
		*t = *s.nodes[simID(i)]
		s.nodes[simID(i)] = t
		// A node may have waited on any node that reaches it, so it follows from the latest completion
		// of each. A run that missed a predecessor still shows as a replaced pass in some order.
		for _, a := range r.tracked {
			if at, ok := s.nodes[simID(a)]; ok && a != i && at.status == "completed" && r.reaches[a]&(1<<i) != 0 {
				s.follows[i] |= s.follows[a] | 1<<a
			}
		}
		s.log("start " + r.label(i))
		if r.held(i) && t.iteration > 1 && s.follows[i]&(1<<i) == 0 {
			s.events.text += fmt.Sprintf(" (pass %d)", t.iteration)
			late := s.arrived[i] &^ s.startedWith[i] &^ r.hubBit()
			gap := late &^ s.unforeseen[i]
			if s.routed&(1<<i) != 0 || late != 0 && gap == 0 {
				r.record(classRouted, s)
			} else {
				var via uint64
				for _, p := range r.tracked {
					if late&(1<<p) != 0 {
						via |= s.follows[p] | 1<<p
					}
				}
				class := r.lateClass(late == 0, i, s, via)
				switch {
				case late == 0 || gap&^(s.pastJoin[i]|s.stale[i]) != 0:
				case gap&s.pastJoin[i] != 0:
					class = classRoutePastJoin
				default:
					class = classStaleEscalation
				}
				r.record(class, s)
				if class != classInputRedelivered {
					return
				}
			}
		}
		r.started(s, i, readyBits)
		var with uint64
		for _, p := range r.tracked {
			if pt, ok := s.nodes[simID(p)]; ok && completedInto(pt, simID(i), t.activatedAt) {
				with |= 1 << p
			}
		}
		s.startedWith[i], s.startedAlong[i] = with, readyBits
		t.status = "running"
	}
	var running []int
	pending := false
	for _, i := range r.tracked {
		if t, ok := s.nodes[simID(i)]; ok {
			if t.status == "running" {
				running = append(running, i)
			}
			pending = pending || t.status == "pending"
		}
	}
	if len(running) == 0 {
		if pending {
			r.record(classStuck, s)
		}
		return
	}
	key := r.key(s)
	if r.seen[key] {
		return
	}
	r.seen[key] = true
	if r.states++; r.states > r.sweep.maxStates {
		r.capped = true
		return
	}
	for _, i := range running {
		for _, decision := range r.decisions[i] {
			child := s.clone()
			if r.complete(child, i, decision) {
				r.explore(child)
			}
		}
	}
}

// lateClass names why work reached node i that does not follow from its own latest pass: every such
// arrival came from a predecessor that had already completed into that pass, or not. via is the nodes
// whose latest passes that work follows from.
func (r *simRun) lateClass(redelivered bool, i int, s *simState, via uint64) string {
	if redelivered {
		if r.predCount(i) > 1 {
			return classJoinRedelivered
		}
		return classInputRedelivered
	}
	if r.entryPairStart(i, s, via) {
		return classEntryPairStart
	}
	if r.multiEntry {
		return classMissedMultiEntry
	}
	return classMissed
}

// entryPairStart reports whether the late work reached i through the sole entrypoint e from the latest pass of k, i
// and k both before e and neither after the other, where k's pass and i's started together, k's without an input of
// its own: e's work reaches every node, as validation requires of a sole entrypoint, so either could hold the other.
func (r *simRun) entryPairStart(i int, s *simState, via uint64) bool {
	for _, e := range r.tracked {
		if r.entryPairs&via&(1<<e) == 0 || r.after[i]&(1<<e) == 0 {
			continue
		}
		for _, k := range r.tracked {
			sibling := k != i && r.after[k]&(1<<e) != 0 && r.after[i]&(1<<k) == 0 && r.after[k]&(1<<i) == 0
			together := s.startedAlong[i]&(1<<k) != 0 && s.firedAlong[k]&(1<<i) != 0
			if sibling && together && via&(1<<k) != 0 && r.inputs[k]&^s.firedWith[k] != 0 {
				return true
			}
		}
	}
	return false
}

// held reports whether the rule can hold node i: an entrypoint, and the Supervisor, which waits on no
// readiness edge, are ready whatever it says.
func (r *simRun) held(i int) bool {
	return !r.shape.isEntry(i) && i != r.shape.hub()
}

// hubBit is the Supervisor's bit, or none without one.
func (r *simRun) hubBit() uint64 {
	if hub := r.shape.hub(); hub >= 0 {
		return 1 << hub
	}
	return 0
}

func (r *simRun) label(i int) string {
	switch i {
	case r.shape.n:
		return "end"
	case r.shape.hub():
		return "sup"
	}
	return fmt.Sprintf("n%d", i)
}

func boolBit(b bool) uint64 {
	if b {
		return 1
	}
	return 0
}

// started notes what node i's new pass foresaw. The rule holds it for an undecided escalation only while
// the escalated node's latest pass escalated, and takes a node past it that runs, or starts with it, for
// one of its own passes, which is false of one its work does not cause once a route started either.
func (r *simRun) started(s *simState, i int, ready uint64) {
	s.foresaw[i], s.staleSeen[i], s.unforeseen[i], s.stale[i], s.pastJoin[i] = 0, 0, 0, 0, 0
	hub := simID(r.shape.hub())
	for _, x := range r.tracked {
		t, ok := s.nodes[simID(x)]
		if !ok || x == i {
			continue
		}
		escalating := t.status == "completed" && slices.Contains(t.firedTo, hub)
		if s.escalated&(1<<x) != 0 {
			if escalating {
				s.foresaw[i] |= 1 << x
			} else {
				s.staleSeen[i] |= 1 << x
			}
		}
		live := t.status == "running" || escalating && s.escalated&(1<<x) != 0 ||
			t.status == "pending" && ready&(1<<x) != 0
		if live && r.after[i]&(1<<x) != 0 && s.viaRoute&(1<<x|1<<i) != 0 && s.follows[x]&(1<<i) == 0 {
			s.pastJoin[i] |= 1 << x
		}
	}
}

// complete applies the workflow's completion and activation to node i deciding decision. It reports
// false when the path ends: cut at the pass bound, or at an arrival the rule should have waited for.
func (r *simRun) complete(s *simState, i int, decision string) bool {
	id := simID(i)
	targets, _, err := EvaluateEdges(r.snap, id, decision)
	if err != nil {
		return false
	}
	s.completions++
	t := new(nodeTracker)
	*t = *s.nodes[id]
	t.status, t.completedAt, t.firedTo = "completed", s.completions, targets
	s.firedWith[i], s.firedAlong[i] = s.startedWith[i], s.startedAlong[i]
	s.nodes[id] = t
	var labels []string
	for _, target := range targets {
		labels = append(labels, r.label(nodeIndex(target)))
	}
	s.log(fmt.Sprintf("%s %q → [%s]", r.label(i), decision, strings.Join(labels, " ")))
	for k := range s.follows {
		s.follows[k] &^= 1 << i
	}
	caused := s.follows[i] | 1<<i
	withdrew := false
	for _, target := range targets {
		if target == simID(r.shape.n) {
			continue
		}
		j := nodeIndex(target)
		existing, exists := s.nodes[target]
		activatedAt := s.completions
		// Each has node k when this arrival carries work from a route k's pass could not foresee, from a
		// stale escalation's route, or from a node past k that k did not cause.
		var unforeseen, stale, pastJoin uint64
		for _, k := range r.tracked {
			fromHub := i == r.shape.hub() && s.foresaw[k]&(1<<j) == 0
			if s.unforeseen[k]&(1<<i) != 0 || fromHub && s.staleSeen[k]&(1<<j) == 0 {
				unforeseen |= 1 << k
			}
			if s.stale[k]&(1<<i) != 0 || fromHub && s.staleSeen[k]&(1<<j) != 0 {
				stale |= 1 << k
			}
			if s.pastJoin[k]&(1<<i) != 0 {
				pastJoin |= 1 << k
			}
		}
		viaRoute := (s.viaRoute>>i&1 | boolBit(i == r.shape.hub())) << j
		switch {
		case exists && existing.status == "pending":
			s.follows[j] |= caused
			s.arrived[j] |= 1 << i
			s.viaRoute |= viaRoute
			for _, k := range r.tracked {
				s.unforeseen[k] |= (unforeseen >> k & 1) << j
				s.stale[k] |= (stale >> k & 1) << j
				s.pastJoin[k] |= (pastJoin >> k & 1) << j
			}
			continue
		case exists && existing.status == "running":
			// An entrypoint is ready whatever the rule says, so only another node's arrival counts.
			if !r.shape.isEntry(j) {
				s.log(fmt.Sprintf("%s replaces %s's running pass", r.label(i), r.label(j)))
				// The Supervisor's edges are outside the rule: its route and an escalation are waited for by no one.
				// Work that follows from j's own latest pass is j's loop, as the start of a pass judges it.
				bit := uint64(1) << i
				switch {
				case !r.held(j) || i == r.shape.hub() || caused&(1<<j) != 0:
				case s.startedWith[j]&bit != 0:
					r.record(r.lateClass(true, j, s, caused), s)
				case s.unforeseen[j]&bit != 0:
					r.record(classRouted, s)
				case s.pastJoin[j]&bit != 0:
					r.record(classRoutePastJoin, s)
					return false
				case s.stale[j]&bit != 0:
					r.record(classStaleEscalation, s)
					return false
				default:
					r.record(r.lateClass(false, j, s, caused), s)
					return false
				}
				r.record(classCollision, s)
			}
			activatedAt = existing.activatedAt
		}
		pass := 1
		if exists {
			pass = existing.iteration + 1
		}
		if pass > r.sweep.maxPasses {
			return false
		}
		// Its new pass supersedes an escalation it made that the Supervisor has not decided.
		if exists && existing.status == "completed" && s.escalated&(1<<j) != 0 &&
			s.nodes[simID(r.shape.hub())].status != "completed" {
			s.escalated &^= 1 << j
			s.withdrawn |= 1 << j
			withdrew = true
		}
		s.nodes[target] = &nodeTracker{status: "pending", iteration: pass, activatedAt: activatedAt}
		s.follows[j] = caused
		s.arrived[j] = 1 << i
		s.routed = s.routed&^(1<<j) | boolBit(i == r.shape.hub())<<j
		s.viaRoute = s.viaRoute&^(1<<j) | viaRoute
		for _, k := range r.tracked {
			s.unforeseen[k] = s.unforeseen[k]&^(1<<j) | (unforeseen>>k&1)<<j
			s.stale[k] = s.stale[k]&^(1<<j) | (stale>>k&1)<<j
			s.pastJoin[k] = s.pastJoin[k]&^(1<<j) | (pastJoin>>k&1)<<j
		}
	}
	switch {
	case i == r.shape.hub():
		for _, target := range targets {
			if j := nodeIndex(target); s.withdrawn&(1<<j) != 0 {
				r.record(classRoutedWithdrawn, s)
			}
		}
		r.decided(s)
	case strings.EqualFold(decision, EscalateDecision):
		// A new escalation is no longer the withdrawn one, so a route answering it is not routed after withdrawal.
		s.escalated |= 1 << i
		s.withdrawn &^= 1 << i
	}
	// A Supervisor pass that answers no escalation any more is withdrawn: it ends with no decision.
	if hub := simID(r.shape.hub()); withdrew && s.escalated == 0 {
		if t, ok := s.nodes[hub]; ok && t.status != "completed" {
			s.log("sup withdrawn")
			withdrawnHub := *t
			withdrawnHub.status, withdrawnHub.completedAt, withdrawnHub.firedTo = "completed", s.completions, nil
			s.nodes[hub] = &withdrawnHub
			for k := range s.follows {
				s.follows[k] &^= 1 << r.shape.hub()
			}
			r.decided(s)
		}
	}
	return true
}

// decided clears what the Supervisor's open pass answered: it decided, or was withdrawn.
func (r *simRun) decided(s *simState) {
	s.escalated, s.withdrawn = 0, 0
	for k := range s.foresaw {
		s.foresaw[k], s.staleSeen[k] = 0, 0
	}
}

// multiEntryLoop reports whether some loop, at any depth, is entered at more than one node, where its
// structure alone does not name its send-back. A loop with one entry has that entry as its head, so
// the loops nested inside it are those left once its edges into that entry are gone. The Supervisor's
// edges, which the rule never walks, are no loop.
func multiEntryLoop(snap *state.GraphRuntimeSnapshot) bool {
	edges := readinessEdges(snap)
	back := make([]bool, len(edges))
	var ids []uuid.UUID
	for _, node := range snap.Nodes {
		ids = append(ids, node.TemplateNodeID)
	}
	var ambiguous func(members []uuid.UUID) bool
	ambiguous = func(members []uuid.UUID) bool {
		for _, loop := range loopsAmong(edges, back, members) {
			inLoop := map[uuid.UUID]bool{}
			for _, id := range loop {
				inLoop[id] = true
			}
			entries := map[uuid.UUID]bool{}
			for _, node := range snap.Nodes {
				if inLoop[node.TemplateNodeID] && node.IsEntrypoint {
					entries[node.TemplateNodeID] = true
				}
			}
			for i, edge := range edges {
				if !back[i] && inLoop[edge.TargetNodeID] && !inLoop[edge.SourceNodeID] {
					entries[edge.TargetNodeID] = true
				}
			}
			if len(entries) > 1 {
				return true
			}
			for i, edge := range edges {
				if !back[i] && inLoop[edge.SourceNodeID] && entries[edge.TargetNodeID] {
					back[i] = true
				}
			}
			if len(entries) == 1 && ambiguous(loop) {
				return true
			}
		}
		return false
	}
	return ambiguous(ids)
}

// predCount is how many other nodes have a readiness edge into node k.
func (r *simRun) predCount(k int) int {
	count := 0
	for p := 0; p < r.shape.n; p++ {
		if p != k && r.hasPred(k, p) {
			count++
		}
	}
	return count
}

// hasPred reports whether some readiness edge runs from node p into node k.
func (r *simRun) hasPred(k, p int) bool {
	for _, edge := range readinessEdges(r.snap) {
		if edge.SourceNodeID == simID(p) && edge.TargetNodeID == simID(k) {
			return true
		}
	}
	return false
}

func nodeIndex(id uuid.UUID) int { return int(id[15]) - 1 }

func (r *simRun) run() {
	size := r.shape.n + 2
	for i := 0; i < r.shape.n; i++ {
		r.tracked = append(r.tracked, i)
	}
	if r.shape.supervisor {
		r.tracked = append(r.tracked, r.shape.hub())
	}
	r.reaches, r.after, r.inputs = make([]uint64, size), make([]uint64, size), make([]uint64, size)
	for _, edge := range forwardEdges(r.snap) {
		r.inputs[nodeIndex(edge.TargetNodeID)] |= 1 << nodeIndex(edge.SourceNodeID)
	}
	if e := r.shape.fedEntry; e > 0 && bits.OnesCount64(r.inputs[e]) >= 2 {
		r.entryPairs = 1 << e
	}
	for _, a := range r.tracked {
		for id := range walk([]uuid.UUID{simID(a)}, readinessEdges(r.snap), nil) {
			r.reaches[a] |= 1 << nodeIndex(id)
		}
		for id := range walk([]uuid.UUID{simID(a)}, forwardEdges(r.snap), nil) {
			r.after[a] |= 1 << nodeIndex(id)
		}
	}
	s := &simState{nodes: map[uuid.UUID]*nodeTracker{}, follows: make([]uint64, size),
		startedWith: make([]uint64, size), firedWith: make([]uint64, size), startedAlong: make([]uint64, size),
		firedAlong: make([]uint64, size), arrived: make([]uint64, size),
		foresaw:   make([]uint64, size),
		staleSeen: make([]uint64, size), unforeseen: make([]uint64, size), stale: make([]uint64, size),
		pastJoin: make([]uint64, size)}
	for i := 0; i < r.shape.n; i++ {
		if r.shape.isEntry(i) {
			s.nodes[simID(i)] = &nodeTracker{status: "pending", iteration: 1}
		}
	}
	r.explore(s)
}

// sweepResult is what one sweep found: per class, how many templates show it and the smallest one.
type sweepResult struct {
	shapes, states, capped int
	counts                 map[string]int
	smallest               map[string]simExample
	elapsed                time.Duration
}

func runSweep(sweep simSweep) sweepResult {
	start := time.Now()
	shapes := make(chan simShape, 256)
	var mu sync.Mutex
	result := sweepResult{counts: map[string]int{}, smallest: map[string]simExample{}}
	var dump *os.File
	if path := os.Getenv("CHORUSKUBE_JOIN_DUMP"); path != "" {
		dump, _ = os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
		defer dump.Close()
	}
	var wg sync.WaitGroup
	for w := 0; w < runtime.NumCPU(); w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for sh := range shapes {
				sh.supervisor = sweep.supervisor
				snap, decisions := sh.snapshot()
				r := &simRun{shape: sh, snap: snap, decisions: decisions,
					multiEntry: multiEntryLoop(snap), sweep: sweep, seen: map[string]bool{},
					found: map[string]simExample{}}
				r.run()
				mu.Lock()
				result.shapes++
				result.states += r.states
				if r.capped {
					result.capped++
				}
				for class, example := range r.found {
					if dump != nil {
						fmt.Fprintf(dump, "%s\t%s\n", class, sh)
					}
					result.counts[class]++
					if old, ok := result.smallest[class]; !ok || smaller(example.shape, old.shape) {
						result.smallest[class] = example
					}
				}
				mu.Unlock()
			}
		}()
	}
	for n := sweep.minNodes; n <= sweep.maxNodes; n++ {
		enumerateShapes(n, sweep.maxBack, sweep.fedEntry, func(sh simShape) { shapes <- sh })
	}
	close(shapes)
	wg.Wait()
	result.elapsed = time.Since(start)
	return result
}

func smaller(a, b simShape) bool {
	if a.n != b.n {
		return a.n < b.n
	}
	if ea, eb := edgeCount(a)+len(a.back), edgeCount(b)+len(b.back); ea != eb {
		return ea < eb
	}
	return a.String() < b.String()
}

func edgeCount(sh simShape) int {
	count := 0
	for _, p := range sh.preds {
		count += len(p)
	}
	return count
}

// TestJoinRuleHoldsOnEverySmallTemplate runs the join rule over every template of a small grammar,
// without and with a Supervisor, in every completion order, and checks that no run gets stuck and no
// node runs again unless it, or work it caused, sent work back; the classes above say what it allows.
func TestJoinRuleHoldsOnEverySmallTemplate(t *testing.T) {
	if os.Getenv("CHORUSKUBE_JOIN_SWEEP") == "large" {
		for _, sweep := range largeSweeps {
			checkSweep(t, sweep, false)
		}
		return
	}
	for _, sweep := range ciSweeps {
		checkSweep(t, sweep, true)
	}
}

// TestStaleEscalationIsWithdrawnInTheSmallestTemplate: the smallest template where a join ran while an
// escalation whose node had run again was undecided, and that escalation's route then fed it, needs three
// passes, which the CI sweeps stop short of. The escalation is withdrawn instead, in every completion order.
func TestStaleEscalationIsWithdrawnInTheSmallestTemplate(t *testing.T) {
	sh := simShape{n: 4, entries: 2, preds: [][]int{nil, nil, {0}, {0}}, branch: make([]bool, 4),
		back: []simBack{{from: 3, to: 2, cond: true}}, supervisor: true}
	snap, decisions := sh.snapshot()
	r := &simRun{shape: sh, snap: snap, decisions: decisions, multiEntry: multiEntryLoop(snap),
		sweep: simSweep{maxPasses: 3, maxStates: 200000}, seen: map[string]bool{}, found: map[string]simExample{}}
	r.run()
	if r.capped {
		t.Fatalf("%s hit the state bound", sh)
	}
	for _, class := range []string{classStaleEscalation, classRoutePastJoin, classMissed, classStuck} {
		if example, ok := r.found[class]; ok {
			t.Errorf("%s: %s\n  events: %s", sh, class, strings.Join(example.events, "; "))
		}
	}
}

// checkSweep logs what a sweep found and, when strict, fails on what the rule promises never to do.
// The larger sweeps also reach overlapping loops the decision record leaves open, so they only report.
func checkSweep(t *testing.T, sweep simSweep, strict bool) {
	result := runSweep(sweep)
	variant := "without a Supervisor"
	if sweep.supervisor {
		variant = "with a Supervisor"
	}
	if sweep.fedEntry {
		variant += ", an entrypoint with inputs"
	}
	t.Logf("nodes %d-%d %s, %d back-edges, %d passes: %d templates, %d states, %d capped, in %s",
		sweep.minNodes, sweep.maxNodes, variant, sweep.maxBack, sweep.maxPasses, result.shapes, result.states,
		result.capped, result.elapsed.Round(time.Millisecond))
	classes := make([]string, 0, len(result.smallest))
	for class := range result.smallest {
		classes = append(classes, class)
	}
	sort.Strings(classes)
	for _, class := range classes {
		example := result.smallest[class]
		t.Logf("%d templates: %s\n  smallest: %s\n  events: %s", result.counts[class], class, example.shape,
			strings.Join(example.events, "; "))
	}
	if result.capped > 0 {
		t.Errorf("%d templates hit the state bound; raise maxStates or narrow the sweep", result.capped)
	}
	if strict {
		for _, class := range []string{classStuck, classMissed} {
			if result.counts[class] > 0 {
				t.Errorf("%d templates: %s", result.counts[class], class)
			}
		}
	}
	for class, bound := range sweep.pendingOwnerDecision {
		switch count := result.counts[class]; {
		case count > bound && strict:
			t.Errorf("%d templates, more than the %d known: %s", count, bound, class)
		case count > bound:
			t.Logf("%d templates, more than the %d known: %s", count, bound, class)
		case count < bound:
			t.Logf("%d templates, fewer than the %d known; lower the bound: %s", count, bound, class)
		}
	}
}

// loopsAmong returns the strongly connected components of members, over edges not yet marked back,
// that contain a cycle: more than one node, or one node with an edge to itself.
func loopsAmong(edges []state.SnapshotEdge, back []bool, members []uuid.UUID) [][]uuid.UUID {
	member := make(map[uuid.UUID]bool, len(members))
	for _, id := range members {
		member[id] = true
	}
	index := make(map[uuid.UUID]int)
	low := make(map[uuid.UUID]int)
	onStack := make(map[uuid.UUID]bool)
	var stack []uuid.UUID
	var loops [][]uuid.UUID
	var visit func(id uuid.UUID)
	visit = func(id uuid.UUID) {
		index[id] = len(index)
		low[id] = index[id]
		stack = append(stack, id)
		onStack[id] = true
		selfEdge := false
		for i, edge := range edges {
			if back[i] || edge.SourceNodeID != id || !member[edge.TargetNodeID] {
				continue
			}
			next := edge.TargetNodeID
			if next == id {
				selfEdge = true
			}
			if _, seen := index[next]; !seen {
				visit(next)
				low[id] = min(low[id], low[next])
			} else if onStack[next] {
				low[id] = min(low[id], index[next])
			}
		}
		if low[id] != index[id] {
			return
		}
		var component []uuid.UUID
		for {
			top := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			onStack[top] = false
			component = append(component, top)
			if top == id {
				break
			}
		}
		if len(component) > 1 || selfEdge {
			loops = append(loops, component)
		}
	}
	for _, id := range members {
		if _, seen := index[id]; !seen {
			visit(id)
		}
	}
	return loops
}
