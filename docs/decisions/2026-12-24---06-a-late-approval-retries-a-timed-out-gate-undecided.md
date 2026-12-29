# A late approval retries a timed-out gate without pre-deciding it

**Status:** current

## Context

While a run waits for a retry after one of its human gates timed out, the workflow still listens on the timed-out
execution's decision channel. A signal arriving there was always read as "retry this gate with the decision supplied":
a new node execution was created, the decision was persisted on it, and the gate completed at once.

An approval that finalizes in steps, one whose signal carries an approval id, cannot complete that way. The gate
completes "approved" without running its finalize steps. Final Approval would pass with its pull requests unmerged, and
Approve Plan would pass without seeding the run's Task set or deleting the Tasks the plan leaves out
([2026-12-19---02](2026-12-19---02-plan-approval-deletes-left-out-tasks.md)).

## Decision

**A late signal carrying an approval id retries the gate with no pre-decision.** The new execution opens through the
normal asynchronous gate path that any fresh gate takes. Its held-approval claim finds nothing, because the late approval
belongs to the timed-out execution. The reviewer's next approval then finalizes like any other.

**A late signal carrying no approval id, a final decision, still pre-decides the retry**, unchanged. It has nothing to
finalize.

The signal's existing `approvalId` tells the two kinds apart, so no field was added.

| Option | Gives us | Costs us |
|---|---|---|
| ✅ Retry the gate without a pre-decision | a late click still revives the run, and the approval finalizes | the reviewer approves a second time |
| Ignore the signal and leave the run awaiting retry | the smallest change | a late click silently does nothing |

The change is behind `workflow.GetVersion(ctx, "late-approval-reopens-gate", workflow.DefaultVersion, 1)`, checked only
once a late signal carries an approval id. A history recorded before the marker answers `DefaultVersion` on replay and
keeps the pre-decided retry's commands. No recorded-history fixture pins that: the tests pin `GetVersion` to
`DefaultVersion` instead, as the repository has no replay-test harness.
