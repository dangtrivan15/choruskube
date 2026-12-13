# Edges declare their kind, and a node waits for every input that can still arrive

**Status:** current

## Context

A template edge had no kind, so the engine guessed four things, each in its own place:

- **A join ran early.** A node ran once every predecessor *already activated* had completed, so a join of uneven
  branches ran when the short one finished, as did one behind a review loop, a decision not made yet or a failed branch
  awaiting its retry. The rest then ran the join again, or collided with it.
- **Loops were not declared.** A rule that waits for every input that can still arrive must leave the edge that goes
  back out of the wait, or a loop's entry and the node sending work back to it wait on each other. Inferred from the
  graph's shape, that edge is guessed wrong when a loop is entered at several nodes.
- **Escalation and the end of a run were implicit.** The Supervisor had no edges: it was paged by the decision
  `escalate`, and its `route:<label>` decision, matched against labels, forced the target ready past its predecessors
  (`forceReady`). A run-ending decision was listed in `terminal_decisions` config. Neither could be checked or shown.
- **A collision failed the sender.** Work reaching a node still running or awaiting a human collided on (run, node,
  iteration) and failed its sender, so the run awaited a retry nobody's mistake had caused.

Moving roadmap work to one run per Story adds two needs: two roadmap gates in one template, and a run that can end
`blocked`.

## Decision

### Five edge kinds

`template_edge.kind` (`V45__edge_kind_and_blocked_status.sql`) takes one of five values; null means undeclared. Both
graph snapshots carry it as `kind`, and the orchestrator reads it as `state.EdgeKind`.

| Kind | Carries | Runs |
|---|---|---|
| `forward` | work on to the next node | between work nodes |
| `send_back` | work back to a node that already ran: a review's revise, a failed test, a gate's redraft | between work nodes, closing a loop |
| `escalate` | a page to the Supervisor, on the decision `escalate` | from an agent node to the Supervisor |
| `re_route` | the Supervisor's route, on the decision `route:<target label>` | from the Supervisor to any other node but End |
| `end` | the end of a path | from a work node to End |

**The Supervisor's edges are stored rows that no author writes.** A template declares only its Supervisor node
(`config_overrides.routing_hub: true`). At seed time `TemplateWriter` adds, through `TemplateEdgeExpander`, an
`escalate` edge from every `ai` or `both` node to it, and a `re_route` edge with the condition `route:<label>` from it
to every other node except End. The orchestrator routes `escalate` and `route:` decisions through them like any other
edge; nothing routes by role.

**End** is a built-in node (label `end`, `config_overrides.end: true` as a JSON boolean, the shared definition `End`)
that never runs: an `end` edge finishes its path and creates no execution. Each former `terminal_decisions` entry is an
`end` edge on that decision. A run still finishes when nothing is ready or running.

**`blocked`** is a new run status, set by an `end` edge on `blocked`, with the precedence cancelled, failed, blocked,
completed. It is finished: the one-live-run-per-Task index admits a new run (`V46__blocked_is_finished.sql`), its
branches are cleaned up as after a completed run, and the Autopilot's failure breaker counts it as neutral, like a
cancel. Only an `end` edge may carry the decision, and a human node is never offered it.

### The readiness rule

**Forward edges** are the `forward` and `end` edges, which the template checks keep acyclic; **readiness edges** add the
declared `send_back` edges. The Supervisor's `escalate` and `re_route` edges are in neither: they reach every node, so a
walk over them would hold every node on a paged Supervisor, and the Supervisor on every agent. **A Supervisor route
fires an edge, but not a readiness edge:** its target waits by the same rule as any node, released once nothing live can
still feed an input it lacks, and nothing forces it past readiness.

A pending node is ready when it is an entrypoint or waits on no predecessor. It waits on:

1. each **forward predecessor** that has not completed into its current pass and can still be reached (below);
2. each predecessor feeding it a `send_back` edge that has not completed into its current pass and is past readiness:
   running, awaiting a human, failed, or completed into an undecided escalation. A pending one, which may be waiting on
   this node, is never waited on.

**Completed into the current pass:** the predecessor's last completion fired an edge into the node at or after the
completion that activated its current pass, ordered by a run-wide count of completions. A pass that routed elsewhere,
such as a review sending work back for revision, does not count, nor does a completion from an earlier pass of a node a
loop activated again. An operator retry, a quota requeue, a pause recovery, a late human decision and a replacement
(below) keep the pass's activation.

**Live:** activated and not completed. A failed node is live, as the run awaits its retry, and a node parked on its
quota stays running. A completed node is also live while the Supervisor has not decided the escalation it completed into
(the Supervisor has not completed, and its current pass began at or before that completion): the route may run it again,
and a join that ran without it would run twice. This is **escalation liveness**.

**Still reached:** a live node reaches the predecessor over forward edges, or a live node that **cannot be held**
reaches it over readiness edges without entering the waiting node or a node forward of it. That walk never starts at a
pending node forward of the waiting node, which may wait on it, but may start at one past readiness, which belongs to an
earlier pass and can send work back. It holds a join while a fixer loop upstream runs (`review → fix → review → merge →
join`): the fixer's only way to `merge` closes the loop.

**Cannot be held:** past readiness, an entrypoint, or pending without a send-back wait and lacking no forward input that
another live node, bar a pending one forward of it, reaches by that second walk. Neither walk holds such a node, so the
rule cannot deadlock: with one the run progresses; without one only the acyclic forward edges hold, so every chain of
waits ends at a node that runs; and a send-back wait is on a node past readiness, which progresses without the waiter.
The send-back edges are the template's own; nothing is inferred.

### Stuck nodes fail the run

When nothing is ready, running, awaiting a human or failed, and the run is not cancelled, a pending node can never run,
and completing the run would report work that never happened as done. So each such node is failed with the predecessors
it waits on (`waiting on <labels>, which can no longer complete`), in its status, its execution log and the run log, and
the run awaits a retry, ending `failed` when the retry window closes. A template that passes the checks below never gets
here; `TestNodesWaitingOnEachOtherFailTheRun` builds one that does not, with a forward cycle.

### Newest input wins

| Target of an arrival | The arrival |
|---|---|
| pending | adds nothing: the pass takes the input when it starts |
| completed | starts a new pass at the next iteration, as a loop does |
| failed | if it is a Supervisor route, runs the node again at the next iteration, as a retry does; any other arrival is left to the node's operator |
| running, or awaiting a human | **replaces** the busy pass |
| a gate whose approval is being applied | is **dropped**, and the gate keeps its pass |

A replacement, in order:

1. **creates the new pass first,** at the next iteration; a refused create leaves the busy pass running and fails the
   sender retryably, as any refused activation does;
2. **keeps the stale pass's review count and activation:** with a fresh activation, a second escalation replacing an
   awaiting Supervisor would drop the first escalation's hold, and its join would run twice;
3. **stops the stale pass as a pause does:** a gate's wait is cancelled first, and the execution is set to `invalidated`
   before its agent workload is deleted, with a warning in its execution log naming the sender.

**A gate whose approval is being applied is never replaced:** it is answered, and replacing it would leave the
approval's merges or roadmap writes applied under an invalidated pass. The input is dropped, with a warning in the
sender's and the gate's execution logs, also when the approval starts applying during the replacement's create, which
yields: the new row is set to `invalidated`, the gate keeps its pass, and its next row is numbered past the voided one.
A dropped input is not replayed if the finalize is refused and the gate reopens on its old input.

**Late work from a replaced pass is ignored by both components.** The orchestrator drops a completion whose execution is
not the node's current one, and does not resume a pass replaced while parked on its quota. The api-server ignores a
status write for an `invalidated` execution, and refuses with 409 to record or withdraw its decision.

**A replaced gate's approvals are voided** (`GateRecheckService#voidForReplacedGate`): those stamped at the replaced
execution, and the gate's finalizing ones unless another execution of the gate is awaiting a human or finalizing. A
replacement that won after a claim has abandoned that finalize, and a live claim would block approving the new pass;
another pass awaiting or finalizing is the kept pass applying its own approval, which stands.

### Derived edge states

`DeriveEdgeStates` (`orchestrator/internal/workflow/graph.go`) gives every edge a state from the trackers and the
readiness rule's reachability:

- **`arrived`:** the source's last completion fired it at or after the target's current pass was activated, and the
  target took the input in. A dropped input never arrives; an edge into End arrives once fired.
- **`not_yet`:** not arrived, and a live node reaches the source over forward edges, or a node that cannot be held over
  readiness edges. The Supervisor's edges, which those walks never reach, read `not_yet` while an escalation is still
  possible: an `escalate` edge while the rule can still run its source, a `re_route` edge while the Supervisor can still
  run or any `escalate` edge reads `not_yet`.
- **`wont_come`:** neither.

The orchestrator, which holds the rule, reports the whole set to the api-server whenever it changes and as the run ends.
The states are for display only and never read back as run state: readiness is recomputed from the trackers each time,
and a failed report is only logged.

### Template checks, at seed and at run start

`GraphValidationService` checks a template when `TemplateWriter#finish` seeds it and when a run starts (`RunService`).
It refuses one unless:

- **every edge has a kind.** If not, the refusal is only `template version has edges without a declared kind; re-seed or
  re-save the template`, as every other check would just restate the old shape;
- **forward edges form no cycle.** The message asks to declare the edge that goes back as `send_back`;
- **every path ends at End:** every node but the Supervisor and End has a way out over a `forward`, `send_back` or `end`
  edge, is reached from the entrypoint, and reaches End. A sink is refused;
- **each decision fires exactly one of the node's edges:** its edges all carry a decision or none does, and edges with
  none are its fan-out. The Supervisor's edges are left out;
- **the Supervisor is reached only by `escalate` edges, from agent nodes, and left only by `re_route` edges,** each to a
  node other than itself and End, on the decision `route:<that node's label>`;
- **End is reached only by `end` edges, every `end` edge reaches it,** it has no outgoing edge, is not the entrypoint,
  and is the template's one End;
- **reserved decisions sit on their own kind** (`blocked` on `end`, `escalate` on `escalate`, `route:…` on `re_route`),
  **labels are unique ignoring case,** as route decisions match them case-insensitively, and **no node declares
  `terminal_decisions`.**

Gone are the rules that a routing hub has no edges and that a template has at most one roadmap gate. The executor stays
tolerant: it repeats only the undeclared-edge check, at start, and otherwise runs a snapshot as it is.

### Roadmap gates

A template may have several roadmap gates. A proposal goes to the gate nearest forward of the node that installs it
(`RoadmapGateResolver#forNode`): breadth-first over `forward` edges from the installing node itself, a tie going to
snapshot node order. This supersedes the one-roadmap-gate-per-graph rule of
[2026-09-30---01-roadmap-extension-proposals](2026-09-30---01-roadmap-extension-proposals.md). Direct roadmap writes
stay refused for every run whose template has any roadmap gate.

### Rollout: replace and drain

The rules above replace the old ones outright, with no `GetVersion` gate. The `activate-target-once` marker, which
guarded the old collision path, is removed, with its recorded replay history
(`diamond-before-activate-target-once.json`) and replay test. A run open across the upgrade would replay against the new
commands and fail, so open runs are finished or cancelled first: disengage the Autopilot, cancel open runs, deploy,
re-engage. Every live template is re-seeded as a version that declares its kinds: Feature Development 59, Roadmap
Provisioner 20, Story Design 8, Task Delivery 8, Delivery Check 3, the e2e templates 17. Older versions stay in the
database, and a run start on one is refused; a snapshot that still has an undeclared edge fails its run at start,
without retry, with the same message.

## Checked by an exhaustive sweep

`TestJoinRuleHoldsOnEverySmallTemplate` (`orchestrator/internal/workflow/join_property_test.go`) runs `FindReadyNodes`
and `EvaluateEdges` without Temporal, with the workflow's completion and activation bookkeeping and its replacement of a
busy pass, over every template of a small grammar, in every completion order, with every decision, up to a bound on the
passes one node, the Supervisor included, runs.

**The grammar:** one or two entrypoints; every other node fed by one or two earlier nodes, which makes forks and joins
of uneven length; a node with several successors forks or chooses one; up to one or two edges back to the same or an
earlier node, conditional (a review's revise) or not (a fixer returning to its review), declared `send_back` if it
closes a cycle and a `forward` feed if not; a node with a conditional edge back and no successor decides `done` into
End. A cycle with no decision on it is left out, as a run entering it never ends. A sweep runs without a Supervisor or
with one, which every node may page and which may route to any node, through stored edges as the seeders write them.

**The invariants**, independent of how the rule classifies edges, are that **no run gets stuck**, and that **a node runs
again only because it, or work that follows from its latest pass, sent work back**. A pass follows from the completions
that fired into it, and from the latest completion of every node that reaches it over readiness edges and completed
before it started. Replacing a running pass counts as running again, and the node is judged by what it had when it
started. Only the first invariant applies to entrypoints, the Supervisor and `routed` passes: those a route activated,
or re-ran with late input all following from a route the pass could not foresee. A pass foresees the escalations
undecided at its start whose node's latest pass is still the escalating one, the promise escalation liveness makes. Not
modelled: nodes never fail, so no route goes into a failed node, and the Supervisor decides by a plain decision, never
an approval, so no gate is finalizing.

### The sweeps of record

Class counts are templates; no sweep caps one.

| Sweep: nodes, edges back, passes | Templates | States | Join re-run | One-input re-run | Replaced | Routed | Stuck | Missed | Multi-entry | Route past a join | Stale escalation |
|---|---|---|---|---|---|---|---|---|---|---|---|
| CI: 3–5, 1, 2 | 24,819 | 452,565 | 3232 | 3021 | 5516 | 0 | 0 | 0 | 0 | 0 | 0 |
| CI, Supervisor: 3–4, 1, 2 | 1,121 | 1,240,069 | 403 | 496 | 685 | 609 | 0 | 0 | 0 | 0 | 0 |
| Large: 3–6, 1, 3 | 757,301 | 36,332,847 | 147208 | 104783 | 209451 | 0 | 0 | 0 | 0 | 0 | 0 |
| Large: 3–5, 2, 2 | 264,070 | 8,276,625 | 55710 | 50025 | 91652 | 0 | 0 | 2506 | 6285 | 0 | 0 |
| Large, Supervisor: 3–4, 1, 3 | 1,121 | 24,391,585 | 434 | 525 | 685 | 609 | 0 | 0 | 0 | 0 | 55 |
| Large, Supervisor: 3–5, 1, 2 | 24,819 | 118,894,451 | 15787 | 13644 | 18392 | 17447 | 0 | 0 | 0 | 68 | 0 |
| Large, Supervisor: 3–4, 2, 2 | 7,590 | 12,477,772 | 2799 | 3121 | 4667 | 4210 | 0 | 124 | 207 | 0 | 0 |

The CI sweep takes about 4 s; with a Supervisor it stops at 4 nodes, as 5 take minutes. It fails on a stuck, missed or
capped template, or on a class above its bound: multi-entry and both route classes at 0 and join re-run at its count in
both sweeps, and `routed` at 0 without a Supervisor, which checks that these three need one. A class below its bound
passes with a log line to lower it.

`CHORUSKUBE_JOIN_SWEEP=large` runs the large sweeps instead, in 677 s. They fail only on a capped template and report
the rest; those with a Supervisor bound both route classes at their counts and log a rise. One step past their bounds
does not fit a run of about 90 minutes: with a Supervisor, 5 nodes at 3 passes is estimated at over 100 minutes alone
and 5 nodes with 2 edges back at about 90, and 4 nodes with 2 edges back at 3 passes outgrows the per-template state
bound.

**Two mutants of rules above are plain misses** on the CI sweep with a Supervisor: a replaced pass taking a fresh
activation, with 80 missed and 8 multi-entry templates, and escalation liveness switched off, with 644 and 115.
Hand-written shapes run as workflow tests: `dag_executor_join_test.go` for readiness, `dag_executor_collision_test.go`
for replacement. The e2e specs cover a run that ends `blocked` (`run-outcome.spec.ts`), an escalation and a route
through the Supervisor's stored edges (`supervisor-node.spec.ts`), and an uneven join that runs once
(`agent-session.spec.ts`).

## Open, measured and bounded

The sweep finds four ways the rule still runs a node again for a reason the invariant does not allow, counted in the
table's join re-run, missed with multi-entry, route-past-a-join and stale-escalation columns. None leaves a run stuck:
in each a node runs again. CI bounds each at its CI count, so none grows unseen in the shapes CI reaches. The sweep logs
each class's smallest template with its events; below, `entries=N` counts entrypoints, `nA>nB` is an edge, `(back)` a
conditional edge back, `(always)` an unconditional one, and `supervisor` marks a Supervisor.

### A delivered input runs again

Smallest: `entries=2 edges=[n0>n2 n0>n3 n1>n3 n2>n0(back)]`. The join n3 runs on n0 and n1; n2, reviewing n0 in
parallel, sends n0 back, and n0's second output reaches n3 again, which runs again or has its running pass replaced; the
sender no longer fails. The rule counts a predecessor that completed into the pass as done. Holding a join while a
delivered predecessor can still run again would change what done means, and would hold every one-input sibling the same
way.

### Two passes of one loop in flight

This needs two edges back, which CI never has. It shows in two ways:

- **The grammar declares a forward feed as a send-back.** With two candidates on one cycle it declares both, though an
  author would draw one as a forward feed. A node does not wait on a pending send-back predecessor, so it runs without
  that feed, which then arrives.
- **Two passes of one loop overlap.** A node restarts, mostly an entrypoint, which is ready regardless, while a node fed
  by its earlier pass still runs and then sends work back from the older pass. Holding the new pass would mean waiting
  on nodes that may be waiting on it: the rule would have to reason about two passes of one loop at once.

Smallest, of the first kind: `entries=1 edges=[n0>n1 n0>n2 n1>n0(back) n2>n1(always)]`, with the events `start n0; n0 ""
→ [n1 n2]; start n1; start n2; n1 "done" → [end]; n2 "" → [n1]; start n1 (pass 2)`. `n2>n1` always feeds n1, but closes
the cycle through `n1>n0`, so it is declared `send_back`.

The sweep's multi-entry templates are this family too: with kinds declared nothing there is ambiguous, and the class
keeps a name from when send-backs were inferred. The first kind is most of it: declaring only the edges that still close
a cycle once the others are gone cut the family from 2,690 + 6,923 to 881 + 2,345 templates, measured on the rule before
newest input wins.

### Work descended from a route reaches a join or a node past it

The class is `classRoutePastJoin`. The rule takes any node past a join, over forward edges, for one of the join's own
passes: one that runs belongs to an earlier pass, one still pending waits for the next. Work descended from a route
breaks that: it starts work past the join that no pass of the join caused, or starts the join while such work is in
flight. Smallest, at 5 nodes: `entries=2 edges=[n0>n2 n2>n3 n3>n4 n4>n0(back)] supervisor`. Routes place n3, then n2;
n3's work goes back through n4 to n0, whose output then replaces n2's running pass.

### The Supervisor acts on an escalation whose node has run again

The class is `classStaleEscalation`. Escalation liveness reads only a node's latest pass, so a node that escalated and
then ran again, here into End, is no longer held; yet the Supervisor still decides the old escalation, and its route
feeds a join back through a loop. The candidate fix is to withdraw an escalation when its node runs again. Smallest, at
3 passes: `entries=2 edges=[n0>n2 n0>n3 n3>n2(back)] supervisor`. n3 escalates, then runs again into End; n2 runs; the
Supervisor's route on n3's old escalation runs n3 a third time, which sends back to n2.

These two arise only when a Supervisor route meets a join fed by a loop while a second branch is in flight, and their
detection needs a route behind the work, so the sweep without a Supervisor never reports them. No seeded template has
that shape: every one with a Supervisor has one entrypoint and no fork, so one node is active at a time and nothing else
is live when a route lands. The consequence is a node running again, never a stuck run.

## Consequences

- **A Supervisor route no longer forces its target past a predecessor still running or awaiting its retry**
  (`TestSupervisorRouteToAPendingJoinLeavesItWaitingOnALiveBranch`). Every seeded template with a Supervisor is linear,
  as story runs will be, so a route releases its target at once (`TestSupervisorRouteReleasesATargetNothingLiveFeeds`).
- **A template version that predates the kinds cannot start a run** until it is re-seeded, and **no history recorded
  before this change replays:** the replay fixture is gone, and the drain makes that safe.
- **A later change to the rule needs a drain, or a marker.** That covers `joinRule`, the edge sets, liveness, the
  activation bookkeeping and the collision table: each changes command sequences, so it needs another drain, or a marker
  read only where the old and new rules disagree.
- **Each change of edge states is one more activity call in the executor's loop.** While the api-server is unreachable,
  the loop waits out that call's retries before it goes on.

## Rejected alternatives

- **Inferring which edge goes back.** An earlier, unmerged rule inferred loops from the graph's shape:
  - a loop was a strongly connected component;
  - its heads were the entries a set of preferences picked;
  - an edge into a head from inside the loop was a back-edge.

  On the same sweep it missed a predecessor in 178 CI templates, all in loops entered at several nodes. There, either
  entry alone breaks the loop, and the graph does not say which edge sends work back. Against the grammar's own
  loops, inference disagreed in 896 CI templates (3.6%), and in 5.2% and 18.1% of the two large sweeps. All 178 are
  among them. Declaring the kind removes that family by construction; the inferring rule's `graph.go` was 764 lines,
  and a declared-kind rule's 479.
- **The published OR-join** (Dumas, Grosskopf, Hettel and Wynn, 2007). A join is ready when no enabled node lies
  upstream of an empty input, and no edge is classified. It never deadlocks. But its pessimistic resolution of two
  joins upstream of each other runs a final approval that can send work back before the review it approves. It
  missed 162 + 1,966 CI templates and passed 20 of the 25 hand tests then in `dag_executor_join_test.go`.
- **A declared OR-join.** A send-back input starts its node on its own, and the OR-join holds over the forward inputs.
  It missed 162 + 427 CI templates and passed 22 of 25.
  - Two joins that conflict only through a send-back path still fire early.
  - A send-back now starts its node while another input is still coming, such as a second reviewer's verdict or a test
    that can replan.
  - Following only forward edges in its conflict test brings the deadlock back: 2 CI templates stuck, 3,410 large.
- **Edge state as run state.** This is per-edge tokens, as in BPMN's dead-path elimination. Each edge holds arrived,
  won't come or not yet. A node starts when every input has arrived or won't come, and starting consumes its inputs.
  - It deadlocks 7,475 CI templates, and 405,983 large. A join that a loop runs again waits for an input from outside
    the loop that arrived once and cannot come again.
  - It starts a node too early in 3,229 + 1,222 CI templates, and passes 21 of 25 hand tests.

  Its repairs, on CI:

  | Repair | Stuck | Missed |
  |---|---|---|
  | no send-back exception | 9,654 | 5,606 + 1,523 |
  | keeping edges pending whenever a decision leads back to its node | 9,291 | 1,608 + 475 |
  | a quiescence step, killing undecided inputs once the run is idle | 0 | 3,231 + 1,533 |
  | both | 0 | 1,766 + 1,018, with 22 of 25 hand tests |

  An edge records what its source did, not whether its source can still fire. Each repair guesses that answer, from
  the graph or from a quiet run. The readiness rule answers it from the trackers.
- **Storing edge state beside node state,** even as a cache. The workflow would have to carry it and keep it in
  agreement with the trackers:
  - a retry, requeue or pause recovery rebuilds a pass whose inputs were already consumed;
  - it is indexed by snapshot edges, which a retry refreshes;
  - it cannot be rebuilt from the database or the trackers, so a continue-as-new would have to carry it.

  Derived states are recomputed from the trackers each time and stored only for display, so they cannot disagree
  with the rule.
- **Re-running the join when a late branch arrives,** as the default for every join. The join runs twice and pays for
  a second agent run, which is what the readiness rule exists to avoid.
- **Template checks forbidding uneven joins.** They forbid the parallel branches templates need, instead of giving
  them a meaning.
- **Following every readiness edge from every live node.** A loop's entry then waits on the join that sends work back
  to it, and the join waits on the entry. Measured before stuck nodes failed the run, a join that sends both branches
  back ran neither, and the run ended completed.
- **Following send-backs from a pending node that could itself be held.** Two joins that can each send work back to a
  shared node, where the untaken branch of each feeds the other, then wait on each other. Neither runs.
- **Queueing a collision's input.** The node would run once more on input already superseded, and a human would answer
  a request already out of date.
- **Failing the sender,** the behaviour this replaces. A collision nobody caused ends the run awaiting a retry.
- **A live note into the running agent.** It is deferred, to be built later as a general inbox. A human gate also has
  no agent to take a note.
- **Keeping the old rules for open runs, instead of a drain.** Open runs were few and stale when this was decided, so
  a drain costs less than any of the three ways to keep them:
  - version markers read only where the old and new rules disagree, as an earlier, unmerged rule did: every later
    change to readiness then needs another branch, and the old commands live on while any old history might replay;
  - a graph-model version on the template: two sets of rules run side by side until the last old version is gone;
  - a new executor workflow: the executor and its tests are duplicated.
- **Synthesizing the Supervisor's and End's edges when a snapshot is built.** Stored rows have template edge ids, and
  the traversed-edge record and the edge states key on them. Validation, the decision options and both snapshots then
  read one edge list, with no Supervisor special case. Synthesized edges would need ids made up per snapshot, and the
  special case in every reader, which is what implicit routing was.
- **Keeping `terminal_decisions`.** A decision that ends a path without an edge was something the checks, the
  decision options and the executor each had to know about apart. As an `end` edge it is checked, offered and drawn
  like any edge, and it can carry `blocked`. It also lets one check, that every path ends at End, replace the old
  definition of a terminal node: one with no edges, or one with terminal decisions.
- **Keeping `forceReady`.** A route forced its target ready past every predecessor. The target could then run while a
  predecessor still ran or awaited its retry, and that predecessor's output later ran it again or collided with it.
  It was also one more flag that every rebuild of a pass had to carry. Without it, the rule releases a route's target
  as soon as nothing live can still feed it, which on a linear template is at once.
- **One roadmap gate per graph.** A story run needs two. Approve Plan materializes the Story's breakdown, and Final
  Approval materializes work deferred during build and review. With only the first, deferred work has no gate. With
  only the last, the breakdown is written unreviewed, and is left behind on a cancel.
