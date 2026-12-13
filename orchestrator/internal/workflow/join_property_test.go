package workflow

import (
	"fmt"
	"os"
	"runtime"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/state"
)

// The join rule's property sweep: its grammar, invariants and pending classes are described in the
// graph-model decision record under docs/decisions/.

// simSweep is one sweep's bounds.
type simSweep struct {
	minNodes, maxNodes int
	maxBack            int
	// maxPasses bounds how many passes one node may run; a path that needs more is cut, not failed.
	maxPasses int
	// maxStates bounds the states explored per template; a template that needs more is reported.
	maxStates int
}

var ciSweep = simSweep{minNodes: 3, maxNodes: 5, maxBack: 1, maxPasses: 2, maxStates: 20000}

// largeSweeps run with CHORUSKUBE_JOIN_SWEEP=large; they take minutes, not seconds.
var largeSweeps = []simSweep{
	{minNodes: 3, maxNodes: 6, maxBack: 1, maxPasses: 3, maxStates: 200000},
	{minNodes: 3, maxNodes: 5, maxBack: 2, maxPasses: 2, maxStates: 200000},
}

type simBack struct {
	from, to int
	cond     bool
}

// simShape is one template of the grammar.
type simShape struct {
	n       int
	entries int
	preds   [][]int
	branch  []bool
	back    []simBack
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
	return fmt.Sprintf("entries=%d edges=[%s] choosing=[%s]", sh.entries, strings.Join(parts, " "),
		strings.Join(branches, " "))
}

func simID(i int) uuid.UUID {
	return uuid.UUID{0xc0, 0xde, 0, 0, 0, 0, 0x40, 0, 0x80, 0, 0, 0, 0, 0, 0, byte(i + 1)}
}

// snapshot builds the template, with each node's decisions. A node's "done" decision ends its path
// at End, simID(n), which is never tracked.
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
	decisions := make([][]string, sh.n)
	for i := 0; i < sh.n; i++ {
		node := state.SnapshotNode{TemplateNodeID: simID(i), Label: fmt.Sprintf("n%d", i), ExecutorType: "ai",
			IsEntrypoint: i < sh.entries}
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
	return snap, decisions
}

// enumerateShapes calls emit with every template of n nodes.
func enumerateShapes(n, maxBack int, emit func(simShape)) {
	for entries := 1; entries <= 2 && entries < n; entries++ {
		preds := make([][]int, n)
		var choosePreds func(j int)
		choosePreds = func(j int) {
			if j == n {
				enumerateBranchesAndBacks(n, entries, preds, maxBack, emit)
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

func enumerateBranchesAndBacks(n, entries int, preds [][]int, maxBack int, emit func(simShape)) {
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
			sh := simShape{n: n, entries: entries, preds: clonePreds(preds), branch: branch,
				back: append([]simBack(nil), chosen...)}
			if !sh.loopsForever() {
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
	// Counted apart: an arrival into a running node, which replaces the running pass.
	classCollision = "collision: work reached a node still running"
)

// pendingOwnerDecision bounds the CI sweep's templates in each class an owner decision leaves open.
var pendingOwnerDecision = map[string]int{classMissedMultiEntry: 0, classJoinRedelivered: 3232}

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
	// reaches is, per node, the nodes a path of template edges leads to from it.
	reaches []uint64
	sweep   simSweep
	seen    map[string]bool
	states  int
	found   map[string]simExample
	capped  bool
}

// simState is the workflow's bookkeeping for one path: trackers, the completion count, and per node
// the nodes whose latest pass its current pass follows from, the predecessors that had completed
// into its pass when it started, and the nodes whose completions fired into its current pass.
type simState struct {
	nodes       map[uuid.UUID]*nodeTracker
	follows     []uint64
	startedWith []uint64
	arrived     []uint64
	completions int
	events      []string
}

func (s *simState) clone() *simState {
	c := &simState{nodes: make(map[uuid.UUID]*nodeTracker, len(s.nodes)),
		follows: append([]uint64(nil), s.follows...), startedWith: append([]uint64(nil), s.startedWith...),
		arrived: append([]uint64(nil), s.arrived...), completions: s.completions,
		events: append([]string(nil), s.events...)}
	for id, t := range s.nodes {
		copied := *t
		copied.firedTo = append([]uuid.UUID(nil), t.firedTo...)
		c.nodes[id] = &copied
	}
	return c
}

func (r *simRun) record(class string, s *simState) {
	if _, ok := r.found[class]; !ok {
		r.found[class] = simExample{shape: r.shape, events: append([]string(nil), s.events...)}
	}
}

// key is everything the rule and the invariants read from a state, so equal keys explore alike.
func (r *simRun) key(s *simState) string {
	var b strings.Builder
	for i := 0; i < r.shape.n; i++ {
		t, ok := s.nodes[simID(i)]
		if !ok {
			b.WriteString("-|")
			continue
		}
		fmt.Fprintf(&b, "%s%d:%x:%x:%x:", t.status, t.iteration, s.follows[i], s.startedWith[i], s.arrived[i])
		for j := 0; j < r.shape.n; j++ {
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
	for _, node := range FindReadyNodes(r.snap, s.nodes) {
		ready = append(ready, nodeIndex(node.TemplateNodeID))
	}
	for _, i := range ready {
		t := s.nodes[simID(i)]
		// A node may have waited on any node that reaches it, so it follows from the latest completion
		// of each. A run that missed a predecessor still shows as a replaced pass in some order.
		for a := 0; a < r.shape.n; a++ {
			if at, ok := s.nodes[simID(a)]; ok && a != i && at.status == "completed" && r.reaches[a]&(1<<i) != 0 {
				s.follows[i] |= s.follows[a] | 1<<a
			}
		}
		s.events = append(s.events, fmt.Sprintf("start n%d", i))
		if i >= r.shape.entries && t.iteration > 1 && s.follows[i]&(1<<i) == 0 {
			s.events[len(s.events)-1] += fmt.Sprintf(" (pass %d)", t.iteration)
			class := r.lateClass(s.arrived[i]&^s.startedWith[i] == 0, i)
			r.record(class, s)
			if class != classInputRedelivered {
				return
			}
		}
		var with uint64
		for p := 0; p < r.shape.n; p++ {
			if pt, ok := s.nodes[simID(p)]; ok && completedInto(pt, simID(i), t.activatedAt) {
				with |= 1 << p
			}
		}
		s.startedWith[i] = with
		t.status = "running"
	}
	var running []int
	pending := false
	for i := 0; i < r.shape.n; i++ {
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

// lateClass names why work reached node i that does not follow from its own latest pass: every
// such arrival came from a predecessor that had already completed into that pass, or not.
func (r *simRun) lateClass(redelivered bool, i int) string {
	if redelivered {
		if r.predCount(i) > 1 {
			return classJoinRedelivered
		}
		return classInputRedelivered
	}
	if r.multiEntry {
		return classMissedMultiEntry
	}
	return classMissed
}

// complete applies the workflow's completion and activation to node i deciding decision. It reports
// false when the path ends: cut at the pass bound.
func (r *simRun) complete(s *simState, i int, decision string) bool {
	id := simID(i)
	targets, _, err := EvaluateEdges(r.snap, id, decision)
	if err != nil {
		return false
	}
	s.completions++
	t := s.nodes[id]
	t.status, t.completedAt, t.firedTo = "completed", s.completions, targets
	var labels []string
	for _, target := range targets {
		if target == simID(r.shape.n) {
			labels = append(labels, "end")
		} else {
			labels = append(labels, nodeLabel(target))
		}
	}
	s.events = append(s.events, fmt.Sprintf("n%d %q → [%s]", i, decision, strings.Join(labels, " ")))
	for k := range s.follows {
		s.follows[k] &^= 1 << i
	}
	caused := s.follows[i] | 1<<i
	for _, target := range targets {
		if target == simID(r.shape.n) {
			continue
		}
		j := nodeIndex(target)
		existing, exists := s.nodes[target]
		activatedAt := s.completions
		switch {
		case exists && existing.status == "pending":
			s.follows[j] |= caused
			s.arrived[j] |= 1 << i
			continue
		case exists && existing.status == "running":
			// An entrypoint is ready whatever the rule says, so only another node's arrival counts.
			if j >= r.shape.entries {
				s.events = append(s.events, fmt.Sprintf("n%d replaces n%d's running pass", i, j))
				r.record(classCollision, s)
				r.record(r.lateClass(s.startedWith[j]&(1<<i) != 0, j), s)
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
		s.nodes[target] = &nodeTracker{status: "pending", iteration: pass, activatedAt: activatedAt}
		s.follows[j] = caused
		s.arrived[j] = 1 << i
	}
	return true
}

// multiEntryLoop reports whether some loop, at any depth, is entered at more than one node, where its
// structure alone does not name its send-back. A loop with one entry has that entry as its head, so
// the loops nested inside it are those left once its edges into that entry are gone.
func multiEntryLoop(snap *state.GraphRuntimeSnapshot) bool {
	back := make([]bool, len(snap.Edges))
	var ids []uuid.UUID
	for _, node := range snap.Nodes {
		ids = append(ids, node.TemplateNodeID)
	}
	var ambiguous func(members []uuid.UUID) bool
	ambiguous = func(members []uuid.UUID) bool {
		for _, loop := range loopsAmong(snap.Edges, back, members) {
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
			for i, edge := range snap.Edges {
				if !back[i] && inLoop[edge.TargetNodeID] && !inLoop[edge.SourceNodeID] {
					entries[edge.TargetNodeID] = true
				}
			}
			if len(entries) > 1 {
				return true
			}
			for i, edge := range snap.Edges {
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

// predCount is how many other nodes have a template edge into node k.
func (r *simRun) predCount(k int) int {
	count := 0
	for p := 0; p < r.shape.n; p++ {
		if p != k && r.hasPred(k, p) {
			count++
		}
	}
	return count
}

// hasPred reports whether some template edge runs from node p into node k.
func (r *simRun) hasPred(k, p int) bool {
	for _, edge := range r.snap.Edges {
		if edge.SourceNodeID == simID(p) && edge.TargetNodeID == simID(k) {
			return true
		}
	}
	return false
}

func nodeIndex(id uuid.UUID) int { return int(id[15]) - 1 }

func nodeLabel(id uuid.UUID) string { return fmt.Sprintf("n%d", nodeIndex(id)) }

func (r *simRun) run() {
	r.reaches = make([]uint64, r.shape.n)
	for a := 0; a < r.shape.n; a++ {
		for id := range walk([]uuid.UUID{simID(a)}, r.snap.Edges, nil) {
			r.reaches[a] |= 1 << nodeIndex(id)
		}
	}
	s := &simState{nodes: map[uuid.UUID]*nodeTracker{}, follows: make([]uint64, r.shape.n),
		startedWith: make([]uint64, r.shape.n), arrived: make([]uint64, r.shape.n)}
	for i := 0; i < r.shape.entries; i++ {
		s.nodes[simID(i)] = &nodeTracker{status: "pending", iteration: 1}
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
		enumerateShapes(n, sweep.maxBack, func(sh simShape) { shapes <- sh })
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
// in every completion order, and checks that no run gets stuck and no node runs again unless it, or
// work it caused, sent work back. See join_property_test.go's grammar and classes for what it covers.
func TestJoinRuleHoldsOnEverySmallTemplate(t *testing.T) {
	if os.Getenv("CHORUSKUBE_JOIN_SWEEP") == "large" {
		for _, sweep := range largeSweeps {
			checkSweep(t, sweep, false)
		}
		return
	}
	checkSweep(t, ciSweep, true)
}

// checkSweep logs what a sweep found and, when strict, fails on what the rule promises never to do.
// The larger sweeps also reach overlapping loops the decision record leaves open, so they only report.
func checkSweep(t *testing.T, sweep simSweep, strict bool) {
	result := runSweep(sweep)
	t.Logf("nodes %d-%d, %d back-edges, %d passes: %d templates, %d states, %d capped, in %s",
		sweep.minNodes, sweep.maxNodes, sweep.maxBack, sweep.maxPasses, result.shapes, result.states, result.capped,
		result.elapsed.Round(time.Millisecond))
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
	if !strict {
		return
	}
	for _, class := range []string{classStuck, classMissed} {
		if result.counts[class] > 0 {
			t.Errorf("%d templates: %s", result.counts[class], class)
		}
	}
	for class, bound := range pendingOwnerDecision {
		if result.counts[class] > bound {
			t.Errorf("%d templates, more than the %d known: %s", result.counts[class], bound, class)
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
