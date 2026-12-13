# Edges declare their kind, and a node waits for every input that can still arrive

**Status:** current

## Context

A template edge had no kind, so the engine guessed four things, each in its own place:

- **A join ran early.** The orchestrator ran a node once every predecessor *already activated* had completed. When
  parallel branches into a join had different lengths, the join ran as soon as the short branch finished. A review
  loop upstream, a decision not made yet and a failed branch awaiting its retry ran the join early in the same way.
  The longer branch's completion then ran the join a second time, or collided with it.
- **Loops were not declared.** Nothing in a template said which edge goes back. A rule that waits for every input
  that can still arrive must leave that edge out of the wait, or a loop's entry and the node that sends work back to
  it wait on each other. Inferred from the graph's shape, that edge is guessed wrong when a loop is entered at several
  nodes.
- **Escalation and the end of a run were implicit.** The Supervisor had no edges. Any agent node paged it with the
  decision `escalate`; its `route:<label>` decision was matched against node labels, and the routed target was
  forced ready past its predecessors (`forceReady`). A decision that ended the run was listed in the node's
  `terminal_decisions` config, not drawn as an edge. Neither could be checked or shown as structure.
- **A collision failed the sender.** Work that reached a node still running or awaiting a human created that node's
  execution at the same iteration again, collided on (run, node, iteration), and failed the node that sent it. The
  run then awaited a retry that nobody's mistake had caused.

Moving roadmap work to one run per Story adds two needs: two roadmap gates in one template, and a run that can end
`blocked`.

## Decision

### Five edge kinds

`template_edge.kind` (`V45__edge_kind_and_blocked_status.sql`) takes one of five values. Null means undeclared. Both
graph snapshots carry it as `kind`, and the orchestrator reads it as `state.EdgeKind`.

| Kind | Carries | Runs |
|---|---|---|
| `forward` | work on to the next node | between work nodes |
| `send_back` | work back to a node that already ran: a review's revise, a failed test, a gate's redraft | between work nodes, closing a loop |
| `escalate` | a page to the Supervisor, on the decision `escalate` | from an agent node to the Supervisor |
| `re_route` | the Supervisor's route, on the decision `route:<target label>` | from the Supervisor to any other node but End |
| `end` | the end of a path | from a work node to End |

**The Supervisor's edges are stored rows that no author writes.** A template declares only its Supervisor node
(`config_overrides.routing_hub: true`). At seed time `TemplateWriter` adds, through `TemplateEdgeExpander`:

- one `escalate` edge from every `ai` or `both` node to the Supervisor;
- one `re_route` edge from the Supervisor to every other node except End, with the condition `route:<label>`.

The orchestrator routes `escalate` and `route:` decisions through these edges like any other. Nothing routes by role.

**End** is a built-in node: label `end`, `config_overrides.end: true` (a JSON boolean), and the shared system node
definition `End`. It never runs. Firing an `end` edge finishes that path and creates no execution. Each former
`terminal_decisions` entry is now an `end` edge whose condition is that decision. A run still finishes when nothing is
ready or running.

**`blocked`** is a new run status.

- An `end` edge whose condition is `blocked` ends the run `blocked`. The precedence is cancelled, failed, blocked,
  completed.
- It is a finished status: the one-live-run-per-Task index admits a new run (`V46__blocked_is_finished.sql`), and the
  run's branches are cleaned up as after a completed run.
- The Autopilot's failure breaker counts it as neutral, as it counts a cancel.
- The decision is reserved. Only an `end` edge may carry it, and a human node is never offered it.

### The readiness rule

The rule reads two sets of edges:

- **Forward edges** are the `forward` and `end` edges. The template checks keep them acyclic.
- **Readiness edges** are the forward edges plus the declared `send_back` edges.

The Supervisor's `escalate` and `re_route` edges are in neither. They reach every node, so a walk over them would hold
every node on a paged Supervisor, and the Supervisor on every agent.

A pending node is ready when it is an entrypoint, or when it waits on no predecessor. It waits on:

1. each **forward predecessor** that has not completed into its current pass and can still be reached (below);
2. each predecessor that feeds it a `send_back` edge, has not completed into its current pass, and is past readiness:
   running, awaiting a human, failed, or completed into an undecided escalation. Such a predecessor waits on nothing,
   so waiting on it cannot deadlock. A pending one is never waited on, because it may be waiting on this node.

**Completed into the current pass:** the predecessor's last completion fired an edge into the node, at or after the
completion that activated the node's current pass. A run-wide count of completions orders the two.

- A pass that routed elsewhere does not count, such as a review sending the work back for revision.
- Nor does a completion from an earlier pass of a node that a loop has activated again.
- An operator retry, a quota requeue, a pause recovery, a late human decision and a replacement (below) keep the
  pass's activation.

**Live:** activated and not completed. A failed node is live, because the run awaits its retry. A node parked on its
quota stays running, so it is live too. A completed node is also live while the Supervisor has not decided the
escalation it completed into: the Supervisor has not completed, and its current pass began at or before that
completion. The route may run the node again, and a join that ran without it would run a second time. This is
**escalation liveness**.

**Still reached:** a forward predecessor can still be reached when either of these holds:

- a live node reaches it over forward edges; or
- a live node that **cannot be held** reaches it over readiness edges, without entering the waiting node or any node
  forward of it.

The second walk never starts at a pending node forward of the waiting node, which may be waiting on it. It may start
at one forward of it that is already past readiness: that node belongs to an earlier pass still in flight, and can
send work back. This walk is what holds a join while a fixer loop upstream runs (`review → fix → review → merge →
join`): the fixer's only way to `merge` closes the loop.

**Cannot be held:** a node past readiness, an entrypoint, or a pending node that both:

- waits on no send-back predecessor; and
- lacks no forward input that another live node reaches over readiness edges, without entering it or a node forward
  of it. A pending node forward of it does not count as such a node.

Neither walk can hold such a node, so it runs.

**Why it cannot deadlock:**

- If a node that cannot be held exists, it is running, awaiting a human, failed or ready, so the run progresses.
- If none exists, the rule reads only forward edges, which have no cycle. Every wait points at an ancestor, and a
  chain of waits ends at a node that runs.
- A wait on a send-back predecessor is a wait on a node past readiness, which progresses without the waiting node.

The send-back edges are the template's own; nothing is inferred.

**A Supervisor route fires an edge, but not a readiness edge.** Its `re_route` edge activates the target like any
edge does. The target then waits by the same rule as any other node, and is released once nothing live can still feed
an input it lacks. Nothing forces it past readiness. While an escalation is undecided, the escalated node counts as
live, as described above.

### Stuck nodes fail the run

When all of these hold, any node still pending can never run:

- nothing is ready;
- nothing runs or awaits a human;
- nothing has failed;
- the run is not cancelled.

Completing the run would report work that never happened as done. So each such node is failed with the predecessors it
waits on (`waiting on <labels>, which can no longer complete`), written to its status, its execution log and the run
log. The awaiting-retry path then offers a retry, and the run ends `failed` when the retry window closes.

On a template that passes the checks below this cannot happen, by the argument above. It guards a snapshot that does
not pass them: `TestNodesWaitingOnEachOtherFailTheRun` builds one with a forward cycle.

### Newest input wins

What an arrival does depends on the target's state:

| Target | The arrival |
|---|---|
| pending | adds nothing: the pass takes the input when it starts |
| completed | starts a new pass at the next iteration, as a loop does |
| failed | if it is a Supervisor route, runs the node again at the next iteration, as a retry does; any other arrival is left to the node's operator |
| running, or awaiting a human | **replaces** the busy pass |
| a gate whose approval is being applied | is **dropped**, and the gate keeps its pass |

A replacement does three things, in order:

1. **It creates the new pass first,** at the next iteration. A refused create then leaves the busy pass running and
   fails the sender retryably, as any refused activation does.
2. **It keeps the stale pass's review count and its activation.** With a fresh activation, a second escalation that
   replaces an awaiting Supervisor would drop the first escalation's hold, and that escalation's join would run twice.
3. **It stops the stale pass the way a pause does.** A gate's wait is cancelled first. The execution is set to
   `invalidated` before its agent workload is deleted, and a warning in its execution log names the sender.

**A gate whose approval is being applied is never replaced.** It is answered, and replacing it would leave the
approval's merges or roadmap writes applied under an invalidated pass.

- The arriving input is dropped, with a warning in the sender's execution log and in the gate's.
- The same holds when the approval starts applying during the replacement's create, which yields. The row just
  created is set to `invalidated`, and the gate keeps its pass.
- The gate's next row is numbered past that voided row.
- A dropped input is not replayed if the finalize is then refused and the gate reopens on its old input.

**Late work from a replaced pass is ignored by both components.**

- The orchestrator drops any completion whose execution is not the node's current one. A pass replaced while it was
  parked on its quota is not resumed.
- The api-server ignores a status write for an `invalidated` execution, which keeps that status. It refuses to record
  or withdraw a decision for it, with 409.

**A replaced gate's approvals are voided** (`GateRecheckService#voidForReplacedGate`). That covers:

- the live approvals stamped at the replaced execution; and
- the gate's finalizing approvals, but only when no other execution of that gate is awaiting a human or finalizing.

A replacement that won after an approval was claimed has abandoned that finalize, and a claim left live would block
approving the new pass. If another pass of the gate is awaiting or finalizing, it is the kept pass applying its own
approval, which must stand.

### Derived edge states

`DeriveEdgeStates` (`orchestrator/internal/workflow/graph.go`) gives every edge one of three states. It reads the
trackers and the readiness rule's reachability:

- **`arrived`:** the source's last completion fired the edge at or after the target's current pass was activated, and
  the target took the input in. A dropped input never arrives. An edge into End arrives once it has fired.
- **`not_yet`:** not arrived, and the rule can still run the source. A live node reaches the source over forward
  edges, or a node that cannot be held reaches it over readiness edges.
- **`wont_come`:** neither.

The readiness walks leave the Supervisor's edges out, so they never reach the Supervisor. Its edges therefore never
read `wont_come` while an escalation is still possible:

- an `escalate` edge reads `not_yet` while the rule can still run its source;
- a `re_route` edge reads `not_yet` while the Supervisor can still run, or while any `escalate` edge reads `not_yet`.

The orchestrator computes the states, since it holds the rule. Whenever the set changes, and once more as the run
ends, it reports the whole set with `PUT /internal/runs/{runId}/edge-states`. The api-server:

- keeps the latest set in `workflow_run.edge_states`;
- announces `edge_states_changed` on `/topic/runs/{runId}`;
- returns the set as `edgeStates` on `GET /api/v1/runs/{id}`.

The states are for display only. Nothing reads them back as run state: readiness is recomputed from the trackers each
time, and a failed report is only logged.

### Template checks, at seed and at run start

`GraphValidationService` checks a template when `TemplateWriter#finish` seeds it, and again when a run starts
(`RunService`). A template is refused unless all of these hold:

- **Every edge has a kind.** Otherwise the message is
  `template version has edges without a declared kind; re-seed or re-save the template`, and no other edge check
  runs.
- **Forward edges form no cycle.** The message asks to declare the edge that goes back as `send_back`.
- **Every path ends at End.** Every node but the Supervisor and End has a way out over a `forward`, `send_back` or
  `end` edge, is reached from the entrypoint, and reaches End. A sink is refused.
- **Each decision a node makes fires exactly one of its edges.** A node's edges either all carry a decision or none
  does, and edges with no decision are its fan-out. The Supervisor's edges are left out of this.
- **The Supervisor is reached only by `escalate` edges and left only by `re_route` edges.**
  - An `escalate` edge runs from an agent node to the Supervisor.
  - A `re_route` edge runs from the Supervisor to a node other than itself and End, with the decision
    `route:<that node's label>`.
- **End is reached only by `end` edges, and every `end` edge reaches it.** End has no outgoing edge and is not the
  entrypoint. A template has exactly one End; none, or two, is refused.
- **Reserved decisions sit only on their own kind.** `blocked` sits only on an `end` edge, `escalate` only on an
  `escalate` edge, and `route:…` only on a `re_route` edge.
- **Labels are unique ignoring case,** since route decisions match labels case-insensitively.
- **No node declares `terminal_decisions`.**

The rule that a routing hub has no edges is gone, and so is the rule of at most one roadmap gate. The executor stays
tolerant: of these checks it repeats only the one for an undeclared edge, at start, and otherwise runs a snapshot as
it is.

### Roadmap gates

A template may have several roadmap gates. A proposal goes to the gate nearest forward of the node that installs it
(`RoadmapGateResolver#forNode`):

- the search is breadth-first over `forward` edges;
- it starts at the installing node itself;
- a tie goes to snapshot node order.

This supersedes the one-roadmap-gate-per-graph rule of
[2026-09-30---01-roadmap-extension-proposals](2026-09-30---01-roadmap-extension-proposals.md). Direct roadmap writes
stay refused for every run whose template has any roadmap gate.

### Rollout: replace and drain

The rules above replace the old ones outright, with no `GetVersion` gate. The `activate-target-once` marker, which
guarded the old collision path, is removed, together with its recorded replay history
(`diamond-before-activate-target-once.json`) and its replay test.

A run open across the upgrade would replay its history against the new commands and fail. So open runs are finished
or cancelled first: disengage the Autopilot, cancel open runs, deploy, then re-engage.

Every live template is re-seeded as a new version that declares its kinds:

| Template | Version |
|---|---|
| Feature Development | 59 |
| Roadmap Provisioner | 20 |
| Story Design | 8 |
| Task Delivery | 8 |
| Delivery Check | 3 |
| the e2e templates | 17 |

Older versions stay in the database. A run start on one is refused by the template check. If a snapshot still has an
undeclared edge, the executor fails the run at start, without retry, with the same message.

## Checked by an exhaustive sweep

`TestJoinRuleHoldsOnEverySmallTemplate` (`orchestrator/internal/workflow/join_property_test.go`) runs `FindReadyNodes`
and `EvaluateEdges` without Temporal. It uses the workflow's completion and activation bookkeeping, and its
replacement of a busy pass. It covers every template of a small grammar, in every completion order, with every
decision, up to a bound on how many passes a node runs.

### The grammar

- one or two entrypoints;
- every other node fed by one or two earlier nodes, which makes forks and joins of uneven length;
- a node with several successors that either forks or chooses one;
- up to one or two edges back, as the sweep sets, to the same node or an earlier one. Each is either conditional (a
  review's revise, a join's send-back) or not (a fixer returning to its review). One that closes a cycle is declared
  `send_back`; one that closes none is a `forward` feed;
- a node with a conditional edge back and no successor, which decides `done` into End over an `end` edge.

Templates with a cycle that has no decision on it are left out, since a run that enters one never ends.

Each sweep runs either without a Supervisor or with one. With a Supervisor, every node may page it with `escalate`,
and it may route to any node, through stored `escalate` and `re_route` edges as the seeders write them.

In the examples below, `entries=N` is the number of entrypoints and `nA>nB` an edge from nA to nB. `(back)` marks a
conditional edge back and `(always)` an unconditional one; an edge back that closes no cycle is a `forward` feed.
`supervisor` marks a template with a Supervisor, `sup` in the events.

### The invariants

The two invariants do not depend on how the rule classifies edges:

- **No run gets stuck.**
- **A node runs again only because it, or work that follows from its latest pass, sent work back.**
  - A pass follows from the completions that fired into it. It also follows from the latest completion of every node
    that reaches it over readiness edges and completed before it started, since it may have waited on any of them.
  - An arrival that replaces a running pass counts as the node running again.
  - The node is judged by what it had when it started. Work that follows from its own latest pass is its loop, and is
    not counted.

Some passes are left out of the second invariant:

- Entrypoints, which are ready regardless, and the Supervisor, which no readiness edge enters.
- A pass a route activated, and a re-run whose late input all follows from a route the pass could not foresee. These
  are `routed`, because a route is no input the rule waits for. They are still checked for getting stuck.

A pass foresees the escalations that are undecided when it starts and whose node's latest pass is still the
escalating one. That is the promise escalation liveness makes.

Not modelled:

- Nodes never fail, so a route into a failed node does not arise.
- The Supervisor decides by a plain decision, never an approval, so no gate is finalizing.

### The sweeps of record

**CI.** Each line below is the summary as logged:

```
nodes 3-5 without a Supervisor, 1 back-edges, 2 passes: 24819 templates, 452565 states, 0 capped
nodes 3-4 with a Supervisor, 1 back-edges, 2 passes: 1121 templates, 1240069 states, 0 capped
```

| Sweep | Join re-run | One-input re-run | Replaced | Routed | Stuck | Missed | Multi-entry | Route past a join | Stale escalation |
|---|---|---|---|---|---|---|---|---|---|
| without a Supervisor | 3232 | 3021 | 5516 | — | 0 | 0 | 0 | — | — |
| with a Supervisor | 403 | 496 | 685 | 609 | 0 | 0 | 0 | 0 | 0 |

The CI sweep runs in about 4 s. With a Supervisor it stops at 4 nodes, as 5 nodes take minutes. It fails on any of:

- a stuck, missed or capped template;
- a bounded class above its bound: multi-entry at 0 in both sweeps, join re-run at 3232 without a Supervisor and 403
  with one, and both route classes at 0.

A class below its bound passes, and the log says to lower the bound.

**Large.** `CHORUSKUBE_JOIN_SWEEP=large` runs the large sweeps instead. They fail only on a capped template, report
everything else, and took 677 s. Each line below is the summary as logged:

```
nodes 3-6 without a Supervisor, 1 back-edges, 3 passes: 757301 templates, 36332847 states, 0 capped
nodes 3-5 without a Supervisor, 2 back-edges, 2 passes: 264070 templates, 8276625 states, 0 capped
nodes 3-4 with a Supervisor, 1 back-edges, 3 passes: 1121 templates, 24391585 states, 0 capped
nodes 3-5 with a Supervisor, 1 back-edges, 2 passes: 24819 templates, 118894451 states, 0 capped
nodes 3-4 with a Supervisor, 2 back-edges, 2 passes: 7590 templates, 12477772 states, 0 capped
```

| Sweep | Join re-run | One-input re-run | Replaced | Routed | Stuck | Missed | Multi-entry | Route past a join | Stale escalation |
|---|---|---|---|---|---|---|---|---|---|
| 3-6, 1 back, 3 passes | 147208 | 104783 | 209451 | — | 0 | 0 | 0 | — | — |
| 3-5, 2 backs, 2 passes | 55710 | 50025 | 91652 | — | 0 | 2506 | 6285 | — | — |
| Supervisor 3-4, 1 back, 3 passes | 434 | 525 | 685 | 609 | 0 | 0 | 0 | 0 | 55 |
| Supervisor 3-5, 1 back, 2 passes | 15787 | 13644 | 18392 | 17447 | 0 | 0 | 0 | 68 | 0 |
| Supervisor 3-4, 2 backs, 2 passes | 2799 | 3121 | 4667 | 4210 | 0 | 124 | 207 | 0 | 0 |

One step past these bounds does not fit a run of about 90 minutes:

- 5 nodes at 3 passes with a Supervisor is estimated at over 100 minutes alone.
- 5 nodes with 2 edges back with a Supervisor is estimated at about 90 minutes alone.
- 4 nodes with 2 edges back at 3 passes outgrows the per-template state bound.

**Two mutants of rules above are caught as plain misses** on the CI sweep with a Supervisor:

- a replaced pass that takes a fresh activation: 80 missed and 8 multi-entry templates;
- escalation liveness switched off: 644 missed and 115 multi-entry.

Hand-written shapes run as workflow tests too: `dag_executor_join_test.go` for readiness and
`dag_executor_collision_test.go` for replacement. The e2e specs cover three outcomes:

- a run that ends `blocked` (`run-outcome.spec.ts`);
- an escalation and a route through the Supervisor's stored edges (`supervisor-node.spec.ts`);
- an uneven join that runs once (`agent-session.spec.ts`).

## Open, measured and bounded

The sweep finds four ways the rule still runs a node again for a reason the invariant does not allow. None leaves a run
stuck: in each, a node runs again. CI bounds each at its CI count, so none can grow unseen in the shapes CI reaches;
the large sweep reports the rest.

### A delivered input runs again

Smallest: `entries=2 edges=[n0>n2 n0>n3 n1>n3 n2>n0(back)]`. The join n3 runs on n0 and n1. n2, reviewing n0 in
parallel, sends n0 back, and n0's second output reaches n3 again. Newest input wins, so the join runs again or its
running pass is replaced; the sender no longer fails.

The rule counts a predecessor that completed into the pass as done. Holding a join while a delivered predecessor can
still run again would change what done means, and would hold every one-input sibling the same way.

Counts: 3232 CI templates without a Supervisor and 403 with one. Large: 147208, 55710, 434, 15787 and 2799, in the order
of the table above.

### Two passes of one loop in flight

This needs two edges back, and shows in two ways:

- **The grammar declares a forward feed as a send-back.** With two candidates on one cycle it declares both, though an
  author would draw one of them as a forward feed. A node does not wait on a send-back predecessor that is still
  pending, so it runs without that feed, which then arrives.
- **Two passes of one loop overlap.** A node restarts, mostly an entrypoint, which is ready regardless, while a node
  fed by its earlier pass still runs. That node then sends work back from the older pass. Holding the new pass would
  mean waiting on nodes that may be waiting on it, so the rule would have to reason about two passes of one loop at
  once.

Smallest, of the first kind: `entries=1 edges=[n0>n1 n0>n2 n1>n0(back) n2>n1(always)]`, with the events
`start n0; n0 "" → [n1 n2]; start n1; start n2; n1 "done" → [end]; n2 "" → [n1]; start n1 (pass 2)`. `n2>n1` always
feeds n1, but it closes the cycle through `n1>n0`, so it is declared `send_back`.

Counts: 0 in CI, which has one edge back. Large, without a Supervisor: 2506 missed, plus 6285 in a loop entered at
several nodes. With one: 124 and 207.

The sweep still reports a loop entered at several nodes as its own class, under a name from when send-backs were
inferred. With the kinds declared nothing there is ambiguous, and those templates are this family too.

The first kind is most of it. Declaring only the edges that still close a cycle once the others are gone cut the
family from 2,690 + 6,923 to 881 + 2,345 templates, measured on the rule before newest input wins.

### A route starts a node past a join

The class is `classRoutePastJoin`: "a route started a join or a node past it; the join ran without what a node past
it fed back".

The rule takes any node past a join (the waiting node), over forward edges, for one of the join's own passes. One that
runs belongs to an earlier pass, and one still pending waits for the next. A route breaks that assumption in one of two
ways:

- it starts work past the join that no pass of the join caused; or
- it starts the join itself while such work is in flight.

Smallest, at 5 nodes: `entries=2 edges=[n0>n2 n2>n3 n3>n4 n4>n0(back)] supervisor`, with the events `start n0;
start n1; n0 "escalate" → [sup]; start sup; sup "route:n3" → [n3]; start n3; n1 "escalate" → [sup]; start sup;
sup "route:n2" → [n2]; start n2; n3 "" → [n4]; start n4; n4 "back0" → [n0]; start n0; n0 "" → [n2]; n0 replaces
n2's running pass`.

Counts: 68 templates in the large Supervisor sweep at 5 nodes, and 0 in CI.

### The Supervisor acts on an escalation whose node has run again

The class is `classStaleEscalation`: "a join ran while a node's earlier escalation was undecided, whose route then fed
it".

Escalation liveness reads only a node's latest pass. A node that escalated and then ran again, here into End, is no
longer held. Yet the Supervisor still decides the old escalation, and its route feeds a join back through a loop.

Smallest, at 3 passes: `entries=2 edges=[n0>n2 n0>n3 n3>n2(back)] supervisor`, with the events `start n0;
start n1; n0 "" → [n2 n3]; start n3; n1 "escalate" → [sup]; start sup; sup "route:n0" → [n0]; start n0;
n0 "escalate" → [sup]; start sup; sup "route:n0" → [n0]; start n0; n3 "escalate" → [sup]; start sup;
n0 "" → [n2 n3]; start n3 (pass 2); n3 "done" → [end]; start n2; n2 "" → []; sup "route:n3" → [n3];
start n3 (pass 3); n3 "back2" → [n2]; start n2 (pass 2)`.

Counts: 55 templates in the large Supervisor sweep at 3 passes, and 0 in CI.

The candidate fix is to withdraw an escalation when its node runs again.

### Where the last two can arise

The last two classes arise only when a Supervisor route meets a join fed by a loop while a second branch is in
flight. Their detection needs a route behind the work, so the sweep without a Supervisor never reports them. No
seeded template has that shape. Every one with a Supervisor has one entrypoint and no fork, so one node is active at a
time, and when a route lands nothing else is live. The consequence is a node running again, never a stuck run.

## Consequences

- **A Supervisor route no longer forces its target past a predecessor still running or awaiting its retry.** The
  target waits for that predecessor (`TestSupervisorRouteToAPendingJoinLeavesItWaitingOnALiveBranch`). Every seeded
  template with a Supervisor is linear, as story runs will be. When a route lands nothing else is live, so a route
  releases its target at once (`TestSupervisorRouteReleasesATargetNothingLiveFeeds`).
- **A template version that predates the kinds cannot start a run.** It must be re-seeded.
- **No history recorded before this change replays.** The replay fixture is gone, and the drain is what makes that
  safe.
- **A later change to the rule needs a drain, or a marker.** That covers `joinRule`, the edge sets, liveness, the
  activation bookkeeping and the collision table. Each changes command sequences, so it needs another drain, or a
  marker read only where the old and new rules disagree.
- **Each change of edge states is one more activity call in the executor's loop.** While the api-server is
  unreachable, the loop waits out that call's retries before it goes on.

## Rejected alternatives

- **Inferring which edge goes back.** The rule this record replaces was never merged. It inferred loops from the
  graph's shape:
  - a loop was a strongly connected component;
  - its heads were the entries a set of preferences picked;
  - an edge into a head from inside the loop was a back-edge.

  On the same sweep it missed a predecessor in 178 CI templates, all in loops entered at several nodes. There, either
  entry alone breaks the loop, and the graph does not say which edge sends work back. Against the grammar's own
  loops, inference disagreed in 896 CI templates (3.6%), and in 5.2% and 18.1% of the two large sweeps. All 178 are
  among them. Declaring the kind removes that family by construction, and the rule shrank from 764 to 479 lines of
  `graph.go` in the measurement.
- **The published OR-join** (Dumas, Grosskopf, Hettel and Wynn, 2007). A join is ready when no enabled node lies
  upstream of an empty input, and no edge is classified. It never deadlocks. But its pessimistic resolution of two
  joins upstream of each other runs a final approval that can send work back before the review it approves. It
  missed 162 + 1,966 CI templates and passed 20 of the 25 join hand tests of the time.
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
  - version markers read only where the old and new rules disagree, as the folded-in rule used: every later change to
    readiness then needs another branch, and the old commands live on while any old history might replay;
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
