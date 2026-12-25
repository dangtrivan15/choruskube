# A gate records when it started waiting

**Status:** current

## Context

A human gate goes from `pending` straight to `awaiting_human`, and only a move to `running` sets
`node_execution.started_at`. A gate's wait start was read from `started_at`, so it was always null and the
Approvals card never showed how long a gate had waited.

## Decision

**The wait start is its own column.** `node_execution.waiting_since` is stamped when a gate opens: an
`awaiting_human` status write through `InternalRunService#updateNodeExecutionStatus` that finds the execution in
any other status. The pending-gate response's `waitingSince` reads it.

**A restore keeps the stamp.** A retried open write that finds the gate already `awaiting_human`, the decision
claim's release (`running` to `awaiting_human`) and a finalize rollback (`finalizing` to `awaiting_human`) all
restore a gate that was already waiting, so none moves it. Each new iteration is a new execution and gets its own
stamp when it opens.

**The stamp is never cleared or backfilled.** A completed or failed gate keeps it. A gate already open when the
column was added stays null, and the Approvals card omits the wait for a null value.

## Why not `started_at`

Setting `started_at` when a gate opens would count a person's wait as node duration everywhere `started_at` and
`completed_at` feed Analytics, such as bottlenecks and durations. Opening a gate does not write `started_at`.
