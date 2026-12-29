# A gate decision is claimed only by the orchestrator, once per claim id

**Status:** current

## Context

A human-gate decision writes several rows before its workflow is told of it: the gate's status moves off
`awaiting_human`, pending drift rechecks are voided, and an approval that finalizes in steps records its approval
(with, for a Story run's plan, the Tasks it deletes and the outside waits the reviewer confirmed). Until now only the
reviewer's click (`POST /api/runs/{runId}/node-executions/{nodeExecId}/decision`) made those writes, and it signalled
Temporal in the same request.

The orchestrator needs to make the same writes as a step of its own, retried by Temporal, without signalling: the
route `POST /internal/runs/{runId}/node-executions/{nodeExecId}/claim-decision`. Two properties follow from that.

- **A retry must not decide twice.** Temporal retries an activity whose response it never saw, so a second call has to
  answer with what the first one recorded rather than conflict or repeat the deletions.
- **Only the orchestrator may decide.** `InternalAuthFilter` admits three credentials on an execution's `/internal`
  routes: the orchestrator secret, the execution's own `JOB_SECRET`, and a Worker credential pinned to the run. A gate's
  own agent, or the Worker running the run, has no business approving the gate it is waiting on.

## Decision

**The gate decision is written by one service method, `GateDecisionClaimService#claim`, for both callers.** It runs
every pre-signal write in one transaction and never signals. The reviewer's click calls it, then signals as before; its
responses, status codes and conflict messages are unchanged.

**A claim is idempotent on a caller-chosen claim id.** The claim is recorded in `gate_decision_claim`, keyed by the gate
execution and the claim id, inside the same transaction as the writes. A call under a recorded claim id returns the
recorded claim (outcome, decision, result, attachment refs, approval id) and writes nothing, whatever state the gate has
reached since. A call under a new claim id on a gate no longer awaiting a decision gets 409. The click mints a fresh
claim id per request, so a double click is still refused by the status claim exactly as before.

**The route is narrowed to the orchestrator in its handler, not in the filter.** The filter has no per-route seam, and
it and `SecurityConfig` guard every internal route; changing them for one route widens the blast radius of a security
change. `OrchestratorOnlyGuard` reads the filter's own settings (`internal.auth.orchestrator-secret-hash`,
`internal.auth.mode`) and refuses any other bearer with 403 before the body is read. It is off when internal auth is
off and only logs in `warn` mode, so it never admits less than the filter's mode intends nor more than the orchestrator.

**The caller supplies the deletion list it showed, and the server does not recompute it.** For a Story run's plan
approval the request carries `listedDeletions` and `confirmedWaits`: the Tasks the reviewer saw listed for deletion and
the outside waits they confirmed, as of the moment they decided. Recomputing at claim time could delete a Task the
reviewer never saw listed, if the plan or the board moved in between. Finalizing still deletes only those listed Tasks
that are deletable when it runs. A list on any other gate, or on a non-approval, is refused with 400.

| Option | Gives us | Costs us |
|---|---|---|
| ✅ Guard called by the one handler | the narrowest change; the filter and `SecurityConfig` untouched | a new orchestrator-only route must call the guard itself |
| A per-route credential table in `InternalAuthFilter` | one place lists every route's credentials | edits a security filter every internal route passes through |
| ✅ Caller-supplied deletion list | deletes only what the reviewer saw | trusts the orchestrator to forward the click-time list |
| Recompute the list at claim time | no list in the request | can delete a Task the reviewer never saw listed |
| ✅ Claim id recorded beside the writes | a retried step answers with the first claim | one row per decision |
| Treat "already decided" as success | no new table | cannot tell a retry from a different decision, nor return the approval id |

`node_execution.decision_intake` records how a gate takes its decision. The workflow-Update intake sets it when the gate
opens, and the API reads it to route a decision either through the Update or through the signal.
