# Runs from before runtime selection are backfilled with the runtime they ran

**Status:** current

## Context

Since runtime selection, every new run carries `runtime` and `model_vendor` in its inputs, and the Worker refuses an
agent node that names neither. A run created before runtime selection carries neither, so
[2026-12-10---01](2026-12-10---01-the-worker-and-the-agent-speak-only-the-vendor-keyed-names.md) left it to fail with
`NoAgentRuntime` at its next agent node: a run waiting to retry could not be retried, on any installation.

That entry rejected a backfill as preserving "a default nobody asked for". It is not a default. Before runtime
selection Claude Code was the only runtime, so `claude-code` against vendor `anthropic` is what every such run ran.

## Decision

**Migration `V43__workflow_run_runtime_backfill.sql` gives every run whose inputs name no `runtime` the inputs
`runtime: claude-code` and `model_vendor: anthropic`.**

- It covers runs in every state, not only open ones, so every run names its runtime and nothing reading a run needs
  an absent case.
- A run that already names a runtime is untouched, so the migration is safe to run more than once.
- The values match the `claude-code` entry in `application.properties`. They state history, so they do not follow an
  installation's configured default runtime.
- A retry re-reads the run's inputs into its snapshot, so a backfilled run waiting to retry runs its next agent node.

**The Worker keeps `NoAgentRuntime`** for a node that still names no runtime. Its message now names the remaining
cause, an api-server older than runtime selection, instead of the run's age.

## Supersedes

- [2026-12-10---01](2026-12-10---01-the-worker-and-the-agent-speak-only-the-vendor-keyed-names.md): its paragraph on
  a run that predates runtime selection, and its rejected alternative "Backfilling open runs".

## Rejected alternatives

- **No backfill: a new run instead.** Every installation with a run waiting to retry from before runtime selection
  has to start it again, losing the nodes it already finished.
- **A one-off SQL repair on a single installation.** It fixes one database; every other installation keeps runs that
  cannot be retried.
- **Backfilling only open runs.** Leaves finished runs as the one place a run names no runtime, for no saving.
- **A read-time default in the snapshot.** The same compatibility shim
  [2026-12-10---01](2026-12-10---01-the-worker-and-the-agent-speak-only-the-vendor-keyed-names.md) removed; the data
  should say what ran.
