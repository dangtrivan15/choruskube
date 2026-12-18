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
2. each predecessor feeding it a `send_back` edge that has not completed into its current pass, and is past readiness
   (running, awaiting a human, failed, or completed into an undecided escalation) or is reached by the second walk
   below. No other is waited on: a pending one may be waiting on this node.

**Completed into the current pass:** the predecessor's last completion fired an edge into the node at or after the
completion that activated its current pass, ordered by a run-wide count of completions. A pass that routed elsewhere,
such as a review sending work back for revision, does not count, nor does a completion from an earlier pass of a node a
loop activated again. An operator retry, a quota requeue, a pause recovery, a late human decision and a replacement
(below) keep the pass's activation.

**Live:** activated and not completed. A failed node is live, as the run awaits its retry, and a node parked on its
quota stays running. A completed node is also live while the Supervisor has not decided the escalation it completed into
(the Supervisor has not completed, and its current pass began at or before that completion): the route may run it again,
and a join that ran without it would run twice. This is **escalation liveness**. It lasts only while the node's latest
pass is the one that escalated: once the node runs again on newer input, its new pass supersedes that one, and the
escalation is withdrawn (below).

**Still reached:** a live node reaches the predecessor over forward edges, or a live node that **cannot be held**
reaches it over readiness edges by one of two walks:

- **The first walk** enters neither the waiting node nor a node **downstream** of it, and never starts at a pending one
  downstream, which may wait on it. It may start at one past readiness, which belongs to an earlier pass and can send
  work back. It holds a join while a fixer loop upstream runs (`review → fix → review → merge → join`): the fixer's only
  way to `merge` closes the loop.
- **The second walk** passes through the nodes downstream. A Supervisor route can start work there that no pass of the
  waiting node caused, and that work can come back into the node's forward or send-back inputs
  (`TestRouteDoesNotStartANodeWhileRoutedWorkPastItCanStillFeedIt`, `…CanStillSendItWorkBack`). The walk starts only at
  a node past readiness or a pending one after the waiting node. It never starts at or passes through a node that
  cannot run again until the waiting node's current pass completes: work through such a node reaches only the waiting
  node's next pass, and waiting for it would cost parallelism and save no run
  (`TestNodeDoesNotWaitForWorkThatCanReachOnlyItsNextPass`).

**Downstream** of a node are the nodes after it over forward edges that may wait on its current pass: each with a
forward input from it or from another downstream node, except an entrypoint with an input from elsewhere. An entrypoint
starts on any input, so work from beside the waiting node can reach one after it, run it, and come back into the
waiting node's inputs (`TestEntrypointPastAJoinThatWorkBesideItReachesHoldsTheJoin`).

**Cannot run again until the waiting node's current pass completes** (`heldByPass`): the waiting node, and each node
after it whose next run needs one of these first. A node running or awaiting a person needs none. A pending or failed
one needs them when a forward input from them has not completed into its pass. A completed or never-activated one
needs them when it has any forward input from them, as its next pass is new. An entrypoint needs them only when it is
completed or never activated and fed by them alone.

**Cannot be held:** past readiness, an entrypoint, or pending, waiting on no send-back predecessor past readiness, and
lacking no forward input that another live node, bar a pending one downstream of it, reaches by the first walk. This
test is the rule's **deadlock guard**. It does not consult the second walk, which starts from the nodes it admits. The
rule cannot deadlock:

- neither forward reach nor the first walk holds such a node, so with one that nothing else holds the run progresses;
- the second walk can hold one, but it starts only at a node past readiness, which progresses without the waiter, or at
  a pending node after the waiting one, so a chain of such holds runs forward over acyclic edges and ends at a node that
  runs or progresses;
- without such a node, only the acyclic forward edges hold, so every chain of waits ends at a node that runs;
- a send-back wait is on a node past readiness, which progresses without the waiter, or comes from the second walk.

The send-back edges are the template's own; nothing is inferred. Without a route, against the rule before the second
walk and the downstream exception for an entrypoint:

- the CI sweep with neither a Supervisor nor an entrypoint with inputs, and the large one at 6 nodes, count the same
  states and classes;
- the large sweep with two edges back holds more, its multi-entry templates down from 6,285 to 6,179;
- the CI sweep without a Supervisor whose entrypoint has inputs goes from 141 missed templates to 0.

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
| completed into an escalation the Supervisor has not decided | starts a new pass, as above, and **withdraws** the escalation; the Supervisor's request goes once it answers none, except while its approval is being applied, and is checked again once that approval is refused or fails |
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

**An escalation is withdrawn when its node runs again.** It asked the Supervisor about one pass of that node. Once
newer input starts another, a route would act on work since redone, so the completion that starts the new pass
withdraws the escalation (`dag_executor_withdraw.go`). It does so only once the new pass's create succeeds: a refused
create has not run the node again, and its escalation stands. Then:

1. **A request that still answers another escalation stays open,** and its execution log says
   `Escalation from <node> withdrawn: it runs again on newer input from <sender>`.
2. **A request that answers none is withdrawn,** stopped as a replaced pass is, with
   `Withdrawn: <node>, whose escalation this pass answered, runs again on newer input from <sender>; no escalation is
   left to answer`. It leaves the Approvals dashboard, a completion still in flight from it is ignored, and the run goes
   on without it. A failed request, such as one that timed out, is withdrawn the same way, so the run does not await its
   retry.
3. **A request whose approval is being applied is never withdrawn,** for the reason a gate being applied is never
   replaced. Its log says `<node> runs again on newer input from <sender>; the decision being applied stands`. Its
   approved route still runs, on the escalation just superseded, so the node runs again and a join it feeds can run
   again (`TestSupervisorWhoseApprovalIsAppliedIsNotWithdrawn`, where the join runs twice).
4. **Once that approval is refused, or its finalize fails,** the request is checked again. It is withdrawn if no
   escalation still stands, with the same line, sender included. Otherwise it logs the line in 1, and stays open after a
   refusal, or stays failed, awaiting its retry, after a failed finalize. A failed finalize that ends in withdrawal lets
   the run go on without a retry; the `failed` write has already voided the approval.

Several nodes or senders are named once each, in the order they came: `Withdrawn: c and d, whose escalations this pass
answered, run again on newer input from a; no escalation is left to answer`.

**A decision on a withdrawn request is refused with 409.** A person deciding it through the public route gets
`Cannot signal decision: node execution is not awaiting a human decision (already decided, or a concurrent request
already claimed it)`, as for any gate no longer awaiting a decision. A decision the orchestrator received before the
withdrawal and is still recording gets the internal route's
`Node execution <id> was replaced by newer work; its decision is not recorded`, and is dropped.

**The Supervisor is shown only escalations that still stand.** The banner on its request and the `escalation.md` it
reads (`ArtifactResolutionService#resolveEscalatingExecution`) skip an escalation whose node has a later execution in
the run, of any status, ordered by iteration: a later execution still pending has no completion time, yet its
escalation is already withdrawn. Of those left, the most recently completed is shown, as before.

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
Provisioner 20, Story Design 8, Task Delivery 8, Delivery Check 3, the e2e templates 18. Older versions stay in the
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
Some sweeps instead make the one entrypoint a node with inputs, every node reachable from it, as template validation
requires; n0 then runs only on work sent back to it.

**The invariants**, independent of how the rule classifies edges, are that **no run gets stuck**, and that **a node runs
again only because it, or work that follows from its latest pass, sent work back**. A pass follows from the completions
that fired into it, and from the latest completion of every node that reaches it over readiness edges and completed
before it started. Replacing a running pass counts as running again, and the node is judged by what it had when it
started. Only the first invariant applies to entrypoints, the Supervisor and `routed` passes: those a route activated,
or re-ran with late input all following from a route the pass could not foresee. A pass foresees the escalations
undecided at its start whose node's latest pass is still the escalating one, the promise escalation liveness makes. The
sweep withdraws an escalation when its node runs again, and the Supervisor's open pass once it answers none, as the
executor does. Not modelled: nodes never fail, so no route goes into a failed node, and the Supervisor decides by a
plain decision, never an approval, so no gate is finalizing and no request stands through its approval.

### The sweeps of record

Measured on the committed tree. Class counts are templates; no sweep caps one. "Entry input" marks the sweeps whose
one entrypoint has inputs.

| Sweep: nodes, edges back, passes | Templates | States | Join re-run | One-input re-run | Replaced | Routed | Routed after withdrawal | Stuck | Missed | Multi-entry | Entry pair | Route past a join | Stale escalation |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| CI: 3–5, 1, 2 | 24,819 | 452,565 | 3232 | 3021 | 5516 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| CI, Supervisor: 3–4, 1, 2 | 1,121 | 1,189,602 | 390 | 494 | 685 | 597 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| CI, entry input: 3–5, 1, 2 | 7,642 | 137,915 | 485 | 1722 | 1993 | 0 | 0 | 0 | 0 | 0 | 2 | 0 | 0 |
| CI, Supervisor, entry input: 3–4, 1, 2 | 335 | 231,441 | 31 | 68 | 106 | 106 | 0 | 0 | 0 | 0 | 1 | 0 | 0 |
| Large: 3–6, 1, 3 | 757,301 | 36,332,847 | 147208 | 104783 | 209451 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Large: 3–5, 2, 2 | 264,070 | 8,225,009 | 55367 | 49664 | 91113 | 0 | 0 | 0 | 2506 | 6179 | 0 | 0 | 0 |
| Large, Supervisor: 3–4, 1, 3 | 1,121 | 21,046,513 | 395 | 505 | 685 | 597 | 56 | 0 | 0 | 0 | 0 | 0 | 0 |
| Large, Supervisor: 3–5, 1, 2 | 24,819 | 113,289,736 | 15462 | 13589 | 18392 | 17373 | 99 | 0 | 0 | 0 | 0 | 0 | 0 |
| Large, Supervisor: 3–4, 2, 2 | 7,590 | 11,805,816 | 2627 | 3106 | 4667 | 4050 | 12 | 0 | 124 | 207 | 0 | 0 | 0 |
| Large, Supervisor, entry input: 3–5, 1, 2 | 7,642 | 20,870,984 | 2381 | 2542 | 3932 | 3916 | 38 | 0 | 0 | 0 | 63 | 0 | 0 |

"Routed after withdrawal" counts a request still open for another escalation that then routed the node whose
escalation it had dropped. It is reported, not bounded: the Supervisor may route any node.

The CI sweeps take about 6 s together; with a Supervisor they stop at 4 nodes, as 5 take minutes. They fail on a stuck,
missed or capped template, or on a class above its bound: multi-entry, route past a join and stale escalation at 0, join
re-run at its count, entry pair at its count where the entrypoint has inputs, and routed at 0 without a Supervisor,
which checks that routed, route past a join and stale escalation need one. A class below its bound passes with a log
line to lower it. CI also runs the smallest template that showed a stale escalation, which needs 3 passes, in every
completion order (`TestStaleEscalationIsWithdrawnInTheSmallestTemplate`).

`CHORUSKUBE_JOIN_SWEEP=large` runs the large sweeps instead, in about 700 s. They fail only on a capped template and
report the rest. Those with a Supervisor bound route past a join and stale escalation at 0, the one whose entrypoint has
inputs also multi-entry at 0 and entry pair at 63, and each logs a rise. One step past their bounds does not fit a run
of about 90 minutes: with a Supervisor, 5 nodes at 3 passes is estimated at over 100 minutes alone and 5 nodes with 2
edges back at about 90, and 4 nodes with 2 edges back at 3 passes outgrows the per-template state bound.

**Two mutants of rules above are plain misses** on the CI sweep with a Supervisor: a replaced pass taking a fresh
activation, with 80 missed and 8 multi-entry templates, and escalation liveness switched off, with 642 and 113.
Hand-written shapes run as workflow tests: `dag_executor_join_test.go` for readiness, `dag_executor_collision_test.go`
for replacement, `dag_executor_withdraw_test.go` for withdrawal. The e2e specs cover a run that ends `blocked`
(`run-outcome.spec.ts`); an escalation and a route through the Supervisor's stored edges, and a request withdrawn when
its escalated node runs again (`supervisor-node.spec.ts`); and an uneven join that runs once (`agent-session.spec.ts`).

## Open, measured and bounded

The sweep finds three ways the rule still runs a node again for a reason the invariant does not allow, counted in the
table's join re-run, missed with multi-entry, and entry-pair columns. None leaves a run stuck: in each a node runs
again. CI bounds each at its CI count, so none grows unseen in the shapes CI reaches. The sweep logs each class's
smallest template with its events; below, `entries=N` counts entrypoints, `entry=nK` names the one entrypoint when it
has inputs, `nA>nB` is an edge, `(back)` a conditional edge back, `(always)` an unconditional one, `choosing=[nK]` a
node that sends its work to one of its successors rather than all, and `supervisor` marks a Supervisor.

Two classes the sweep found are fixed: work descended from a route reaching a join or a node past it
(`classRoutePastJoin`), by the second walk, and the Supervisor acting on an escalation whose node has run again
(`classStaleEscalation`), by withdrawal. Both stay as regression guards, bounded at 0 in the CI sweeps and the large
Supervisor sweeps, and both are 0 in every sweep. That 0 holds for what the sweep models, which has no approval being
applied. A Supervisor request whose approval is being applied is never withdrawn, so its approved route on a superseded
escalation still runs, and a join fed by that node can run again (`TestSupervisorWhoseApprovalIsAppliedIsNotWithdrawn`,
where the join runs twice).

### A delivered input runs again

Smallest: `entries=2 edges=[n0>n2 n0>n3 n1>n3 n2>n0(back)]`. The join n3 runs on n0 and n1; n2, reviewing n0 in
parallel, sends n0 back, and n0's second output reaches n3 again, which runs again or has its running pass replaced; the
sender no longer fails. The rule counts a predecessor that completed into the pass as done. Holding a join while a
delivered predecessor can still run again would change what done means, and would hold every one-input sibling the same
way.

### Two passes of one loop in flight

This needs two edges back, which CI never has. It shows in two ways:

- **The grammar declares a forward feed as a send-back.** With two candidates on one cycle it declares both, though an
  author would draw one as a forward feed. A node does not wait on a pending send-back predecessor the second walk does
  not reach, so it runs without that feed, which then arrives.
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

### Two nodes before an entrypoint start together

The class is `classEntryPairStart`. Two sibling nodes, neither after the other, lie before an entrypoint, and each lacks
an input that the other's work can bring back through it. Each could hold the other only over a send-back, and the
readiness walks start only at a node that cannot be held: the deadlock guard. As each could be held by the other, the
guard admits neither, so neither holds the other, and both start together. The first to finish comes back around through
the entrypoint, which starts on any input, and replaces the other's pass.

Smallest: `entry=n4 edges=[n0>n1 n0>n2 n1>n2 n0>n3 n1>n3 n2>n4 n3>n4 n4>n0(always)] choosing=[n0]`, with the events
`start n4; n4 "" → [n0]; start n0; n0 "f0" → [n1]; start n1; n1 "" → [n2 n3]; start n2; start n3; n2 "" → [n4]; start
n4; n4 "" → [n0]; start n0; n0 "f2" → [n3]; n0 replaces n3's running pass`. n1 feeds n2 and n3, both lacking n0; n2's
work runs n4, which sends work to n0, whose output replaces n3's running pass. With a Supervisor, routes leave the pair
without their input: `entry=n3 edges=[n0>n1 n0>n2 n1>n3 n2>n3 n3>n0(back)] supervisor`.

It is bounded at 2 templates in the CI sweep without a Supervisor, 1 with one, and 63 in the large sweep, all in the
sweeps whose entrypoint has inputs. It predates the second walk: the rule before it started both as well, taking each as
a node that cannot be held, since it took every node after a waiting one, an entrypoint included, to wait on it, and the
CI sweep without a Supervisor whose entrypoint has inputs shows 2 such templates under it too. The sweep files it only
where the entrypoint has two or more forward inputs, and no template seeded for production has an entrypoint with a
forward input.

A fix is open, pending an owner decision. A tie-break in the deadlock guard would let one of such nodes, first in
snapshot order, hold the others. It needs a new argument that the rule cannot deadlock, and a tie-break that looks only
at pairs fails on a cycle of three. Starting an entrypoint unconditionally only on its first pass is rejected below.

## Consequences

- **A Supervisor route no longer forces its target past a predecessor still running or awaiting its retry**
  (`TestSupervisorRouteToAPendingJoinLeavesItWaitingOnALiveBranch`). Every seeded template with a Supervisor is linear,
  as story runs will be, so a route releases its target at once (`TestSupervisorRouteReleasesATargetNothingLiveFeeds`).
- **A node that a route starts, or that routed work reaches, waits for routed work downstream of it** that can still
  feed it, instead of starting and being replaced by that work's result.
- **A node waits for work beside it that can run an entrypoint after it** and come back into its inputs, with or without
  a route (`TestEntrypointPastAJoinThatWorkBesideItReachesHoldsTheJoin`).
- **A Supervisor request whose every escalation has been superseded is withdrawn,** unless its approval is being
  applied: it leaves the Approvals dashboard, a decision sent on it gets 409, and the run goes on without it, where
  before the request waited until it timed out and the run then awaited a retry.
- **A template version that predates the kinds cannot start a run** until it is re-seeded, and **no history recorded
  before this change replays:** the replay fixture is gone, and the drain makes that safe.
- **A later change to the rule needs a drain, or a marker.** That covers `joinRule`, the edge sets, liveness, the
  activation bookkeeping, the collision table and withdrawal: each changes command sequences, so it needs another drain,
  or a marker read only where the old and new rules disagree.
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
- **Following routed work downstream into forward inputs only.** It left 28 of the 68 templates of the large Supervisor
  sweep at 5 nodes in which work descended from a route reached a join or a node past it. Routed work can also come
  back through one of the waiting node's own send-back inputs, which that rule never waits on
  (`TestRouteDoesNotStartANodeWhileRoutedWorkPastItCanStillSendItWorkBack`).
- **A second walk through every node downstream.** Without the stop at a node that cannot run again until the waiting
  node's pass completes, a fork into a loop loses its parallelism even without a Supervisor: the loop's head waits for a
  branch whose work can reach only the head's next pass. It changed 192 of the 24,819 CI templates without a
  Supervisor, and saved no run.
- **Queueing a collision's input.** The node would run once more on input already superseded, and a human would answer
  a request already out of date.
- **Failing the sender,** the behaviour this replaces. A collision nobody caused ends the run awaiting a retry.
- **A live note into the running agent.** It is deferred, to be built later as a general inbox. A human gate also has
  no agent to take a note.
- **Holding an escalation open after its node runs again,** until the Supervisor decides it. It also brings stale
  escalations to 0, but needs state the trackers do not hold: which escalations a Supervisor pass answers. It leaves an
  out-of-date request in front of a person, and a join fed by the escalated node waits for that decision even after
  the node ran again and finished. Measured, it also leaves more join re-runs than withdrawal.
- **Refusing a route on a stale escalation.** With withdrawal, no stale escalation is left to route on, so there is
  nothing left to refuse.
- **Leaving route past a join and stale escalation open and bounded,** at 68 and 55 templates of the large Supervisor
  sweeps. That was this record's earlier state; both are fixed instead.
- **Starting an entrypoint unconditionally only on its first pass,** for two nodes before an entrypoint that start
  together. Its later passes would obey the rule like any node's, so a pass that a send-back starts in an entrypoint
  would wait for its other inputs: a product change. It surfaces 2,502 missed templates in the CI sweep without a
  Supervisor, and 140 with one, and breaks two executor tests.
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
