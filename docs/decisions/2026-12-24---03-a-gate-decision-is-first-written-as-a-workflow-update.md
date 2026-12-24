# A gate decision is first written as a Workflow Update, on gates marked for it

**Status:** current

## Context

A reviewer's decision on a human gate used to be written in two steps. First the API claimed the gate in PostgreSQL:
it moved the status off `awaiting_human`, stamped an approval, voided held stamps and, at a Story run's plan approval,
listed the Tasks to delete. Then it signalled the run's workflow with `human-decision-{execID}`.

A process that died between the two steps, or a failed release of the claim after a failed signal, left the gate
claimed with no signal ever sent. Every later click got 409 "already deciding or decided", and nothing recovered the
gate. That included Approve Plan, which seeds the Task set, and Final Approval, which merges the pull requests.

The orchestrator can now take a decision as the `human-decision` Workflow Update. A read-only validator admits one
decision per waiting gate. The handler marks the gate decided and makes the claim through
`POST /internal/runs/{runId}/node-executions/{nodeExecId}/claim-decision`, as an activity Temporal retries (see
[2026-12-24---02](2026-12-24---02-a-gate-decision-is-claimed-only-by-the-orchestrator.md)). That claim is idempotent on
its claim id.

## Decision

**On a marked gate, the Update is the decision's first durable write.**
- `RunService#decideGate` makes no write of its own. It runs the click's read-only checks, then sends the Update and
  waits for the workflow to accept it.
- The Update id is the gate's execution id plus a key the web UI makes once per click (`SignalRequest#clickKey`). The
  same id is the claim id.
- A resent click, or a retry of a reply that was lost, therefore reaches either the Update Temporal already holds or
  the claim already recorded. Either way it gets the first click's answer.
- An accepted Update is durable. Temporal retries its claim until the claim lands, so a crash at any point leaves
  either nothing recorded or a decision that will be recorded.

**Each Update carries an accept-by time.**
- The time is ten seconds after the click. The validator refuses an Update that arrives after it.
- The API stops waiting twelve seconds after that: one workflow-task round trip (Temporal's default ten-second
  workflow-task timeout, since a task that started before the accept-by time may still accept the Update) plus a
  two-second clock margin. Only then does it answer 503 "nothing was recorded, decide again", so that answer is
  final: a late Update cannot still decide the gate.
- The wait for the claim ends at the reply budget, measured from the click rather than from acceptance, so a late
  acceptance cannot hold the reply past the proxy's timeout.
- Until then, a refusal is resent under the same id. That covers a click on a gate whose workflow has not yet read its
  intake confirmation, and a concurrent click whose claim is still landing.

**The replies keep today's shapes.**
- **200 `signaled` / `finalizing`:** once the claim completes, or once the Update is accepted if the claim is still
  running after the reply budget. The budget is below the proxy's 60 s timeout.
- **409:** today's conflict text, for a gate no longer awaiting a decision. Distinct texts cover a claim the API refused
  after acceptance (the workflow reopens the gate), a claim that failed for good (the gate's step fails), and a
  workflow that has ended.
- **400:** a payload over 256 KB, which Temporal would reject and would otherwise keep in the run's history.

**Updates roll out per gate, marked by `node_execution.decision_intake`, instead of draining open runs.**
- When the workflow opens a gate it asks for update intake. The API records the marker and echoes
  `decisionIntakeConfirmed: true`.
- A gate takes Updates only if both sides agree: the API sees the marker, and the workflow read the confirmation.
- Every other gate keeps the claim-then-signal path until its run ends. That covers a gate opened before the change,
  an old orchestrator talking to a new API, and the reverse. So the parts deploy in any order, and nothing in flight
  has to drain.
- Only an orchestrator-authenticated write may set the marker. A gate's own agent or its Worker cannot switch a gate
  onto a path its workflow does not serve.

**There is no claim timestamp, no stale-claim takeover and no sweep.** Nothing is written before the Update is
accepted, and once it is, Temporal owns the retries. So no half-made claim is left behind for a later click or a
background job to time out and take over. A takeover would also need a clock-based guess about whether the first
writer is dead, and a wrong guess would decide the gate twice.

| Option | Gives us | Costs us |
|---|---|---|
| ✅ Update first, claim as a retried activity | no state in which a gate is claimed but its workflow is never told | a decision needs a live orchestrator to be accepted; clicks during an outage get 503 |
| Claim first, then signal (the old path) | works while the orchestrator is down | a crash between the steps strands the gate |
| Claim first, with a timestamp and a stale-claim takeover or sweep | keeps the claim-first order | a clock-based liveness guess that can decide twice, and a background job |
| ✅ Per-gate intake marker | any deploy order; no drain | two decision paths until the old runs end |
| Drain open runs and delete the signal path | one path | an outage window, and in-flight gates must finish first |

**Known gap.** Suppose one attempt of the gate-open write sets the marker, its reply never reaches the workflow, and
every later attempt fails. The API then sees a marked gate whose workflow never read the confirmation, so every Update
is refused and each click gets 503 until the gate times out or is retried. The gate-open write now retries for up to 15
minutes, so the gap is narrowed to an API that commits the marker and then stays unreachable for that whole window.
Falling back to the signal path for such a gate was rejected: the API cannot tell that case from a slow workflow, and
signalling a gate whose workflow does serve Updates would decide it twice.
