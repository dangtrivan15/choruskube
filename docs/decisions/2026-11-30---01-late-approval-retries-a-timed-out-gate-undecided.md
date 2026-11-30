# A late approval retries a timed-out gate without pre-deciding it

**Status:** current

## Context

While a human gate's run waits for a retry after that gate timed out, the workflow still
listens on the timed-out execution's decision channel. Any later signal there is treated as
"retry this gate with the decision supplied": a new node execution is created, the decision is
persisted on it, and the gate completes immediately with that decision.

For an approval that finalizes in steps (a merge-on-approval gate), that is unsafe: the gate
completes "approved" without ever running its finalize steps, so nothing merges and no roadmap
write happens. A click racing the gate's timeout can pass a Final Approval with its pull
requests unmerged.

## Decision

**A late signal carrying an approval id now retries the gate with no pre-decision**, instead of
completing it. The retried execution opens through the normal asynchronous gate path — the same
one any fresh gate open takes — so the held-approval claim at open finds nothing (the timed-out
node's failure already voided it), and a reviewer's next approval finalizes it like any other.

**A late signal carrying no approval id — a final decision — still pre-decides the retry**,
unchanged: it has nothing to finalize, so completing it immediately is still correct.

| Option | Gives us | Costs us |
|---|---|---|
| ✅ Retry the gate without a pre-decision | a late click still revives the run and the approval finalizes | the reviewer approves a second time |
| Ignore the signal and leave the run awaiting retry | the smallest change | a late click silently does nothing |

The run already treats a late click as a request to retry; only the pre-decision was unsafe, so
reopening the gate costs the reviewer one extra click instead of silently dropping their signal.

**Only a signal-path gate can reach this at all.** A gate whose decision instead arrives as a
Temporal Workflow Update is validated against its own open/waiting/undecided state before
admission, so a stale click there is refused outright rather than reaching this retry logic.

The change is behind `workflow.GetVersion(ctx, "late-approval-reopens-gate", workflow.DefaultVersion, 1)`,
checked only once a late signal actually carries an approval id — a run whose history was
recorded before this change never recorded that check and keeps the old pre-decided retry on
replay, because Temporal answers a version call absent from history with its minimum. This is
the repo's first committed workflow-history fixture
(`orchestrator/internal/workflow/testdata/histories/`) and first replay test
(`TestReplayRecordedHistories`); the recorder that produced the fixture
(`history_record_test.go`, tag `recordhistory`) runs only by hand, against the code that fixture
must predate, and is excluded from `go test ./...`.

This Task touches only the public `choruskube` repository's orchestrator.
