# Human-gate decisions arrive as a Workflow Update, not a signal

**Status:** current; supersedes, for a gate opened with update intake, the claim-before-signal
decision intake of
[2026-10-11---02](2026-10-11---02-async-gate-finalize-on-the-worker.md)

## Context

A gate decision used to cross two systems in two steps: the API claimed the gate in PostgreSQL
with one compare-and-set, then signalled the run's workflow. The window between those two steps
could strand a gate — a crash, or a signal that errored after Temporal had actually taken it,
left the gate claimed with no decision on its way in, invisible to the pending-approvals inbox and
refusing every click until its timeout failed the node. A signal also carries no id, so a send
that errored after landing looked identical to one that never landed, and the API would release a
claim the workflow was already acting on.

## Decision

**A gate opened under the new intake takes its decision as a Temporal Workflow Update instead of
a signal.** Temporal records an accepted update durably under the id its caller fixes, so
admitting the decision and recording that it happened become one step, with nothing left for a
recovery sweep to find. The API's write of the decision — the claim — moves into the workflow's
own update handler, which calls back into the API only once Temporal has already durably accepted
the decision.

**One update name, `gate-decision`, carries every gate's decision, with the gate named in its
input.** Temporal rejects an update sent before any handler of its name is registered, but buffers
a signal sent before anyone reads it — so, unlike the per-execution signal channel, the handler is
registered once, before the main loop, and a gate's own open can never race its handler's
registration. The handler's validator looks the gate up in an in-memory registry built as gates
open.

**Each click's update id is derived from the gate and a click key the caller supplies.** A click
with no key gets a fresh one, so it decides at most once but a resend of it cannot be matched; a
system-initiated resume derives its key from what it is resuming, so repeated passes converge on
one decision. The update also carries an accept-by time, enforced by the workflow's own clock
inside the validator — once past it, the update is refused rather than queued, so an error reply
to the reviewer is always final. The validator is read-only (a command inside it would wedge the
run): it admits an update only for a gate that is open for updates, waiting, undecided, and
within its accept-by time. A gate the API already shows awaiting a decision is not yet waiting
for the fraction of a second its workflow spends on the held-approval check, so the API resends
a not-waiting refusal under the same update id while the gate still awaits a decision and the
accept-by time allows; a rejection is not recorded, so the resend is a fresh attempt, and a 409
then only ever means the gate was already decided.

**The handler's claim step is the only database write.** It marks the gate decided before its
first await, fixes a decision id deterministically from the update id (a pure function, so it
costs no workflow command), and calls a new internal route scoped to the run and the gate's
execution, under the same orchestrator credential every other gate step uses. That route makes,
in one transaction, the same writes the old synchronous claim made for the same decision: moving
the gate out of awaiting a decision, voiding held or left-behind approvals, and inserting the
approval record under the id the handler fixed. It re-checks every attachment reference against
the run before storing it, and publishes the gate's status event after commit. A repeat of the
same claim — Temporal's own at-least-once retry of the handler's activity call — answers success
from what is already live: an approval record under the fixed id, or a final-decision gate already
past awaiting a decision.

**Each gate records which way it takes its decision, confirmed by the API that opened it.** A
nullable column, written once at the gate's open and never after, means empty is the signal path.
The workflow asks for update intake at open and only registers the gate for updates when the
answer confirms it — so a gate opened by an API that predates the field, or whose write failed,
stays on the signal path by construction, and both sides always agree regardless of which
component deploys first. The Workflow Update code itself sits behind its own version marker, so a
run that opened a gate before the upgrade keeps the signal path for the rest of its life, and a
recorded history from before the change replays unchanged.

**The API answers once the claim completes, bounded.** It waits for Temporal to accept the update
for the accept-by window plus a workflow-task timeout and a small clock margin, then for the
update's own result for a further bounded budget; accepted but not yet complete within that
budget still answers 200, since the gate's real status follows over the existing WebSocket
channel. Every reply a reviewer already knew — the 200s, the 409 text for a gate not awaiting a
decision, the finalize protocol — stays exactly as it read on the signal path. The new replies
are a 503 meaning nothing was recorded and to decide again, used whenever the update's own clock,
not a sweep or a retry, is what makes an error final; a 409 saying the run's workflow has already
ended; a 500 naming a claim step that could not finish; and a 400 for a decision too large to
deliver as an update.

## Supersedes

- From [2026-10-11---02](2026-10-11---02-async-gate-finalize-on-the-worker.md), the rule that the
  API claims a gate's decision in the same request that decides it, before Temporal ever holds
  it — for a gate opened with update intake only. That entry's synchronous/asynchronous finalize
  split, its retry rules, and its held-approval re-apply at gate open all carry over unchanged on
  both paths; only *when* the claim happens, and which component makes it, changed.

## Consequences

- **A gate opened before this change, or by an older API or orchestrator, keeps the
  claim-then-signal path for the rest of its life.** Nothing is backfilled; the one new column is
  nullable with no index.
- **A decision needs a live orchestrator to be accepted.** During an orchestrator outage, a
  decision is refused with "decide again" for the outage's length plus at most the accept-by
  window; nothing is queued, because Temporal keeps an unaccepted update only in memory with no
  expiry of its own.
- **A one-time window exists while a rolling API deploy serves old and new replicas side by
  side.** A click on a gate the newer replica just opened for updates can still reach the older
  replica, which claims and signals it as before; the gate ignores the signal and stays claimed
  until its timeout. This needs a gate opened and decided within the seconds of one rolling
  restart, once per deployment — cancelling the run clears it if it ever happens.
- **The update records more than the signal it replaces.** Besides the reviewer's feedback, it
  also carries the edited roadmap document and any Story-spec move, which now live in the run's
  own workflow history for its namespace's retention period, independent of the run artifacts'
  own expiry.
- **A run accepts at most 2000 gate decisions as updates** (Temporal's own per-run allowance;
  rejected updates do not count), which no template comes close to needing.
- **A deployment running an older Temporal server reports a run that ends mid-update
  differently from a newer one** — one answers "not found", the other names the run's ending in
  the update's own failure. The API maps both to the same reply. This repo's own stack runs the
  older server, so only unit tests exercise the newer answer.
