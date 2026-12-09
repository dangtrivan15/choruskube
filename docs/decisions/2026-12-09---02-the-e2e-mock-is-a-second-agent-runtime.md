# The e2e mock is a second agent runtime, and the driver honours what a runtime describes

**Status:** current

## Context

The e2e stack stood in for the agent with `mock-agent.sh`, a script node that read `/workspace/config.json` and
bypassed the driver's runtime path entirely. With the driver reaching every AI node through
[the runtime contract](2026-12-08---01-core-talks-to-an-agent-runtime-through-an-executable-contract.md), a stand-in
that skips that path proves nothing about it: the request, the result file, `describe`, session export and import and
the quota park were all exercised only by the real Claude adapter, which e2e cannot run.

The driver also assumed every runtime had every capability. A second runtime is the first reader that does not.

## Decision

**The e2e mock is a runtime, `agent-images/claude-code/agent-runtime-mock`.** It is installed only in the
`claude-code:e2e` image and selected like any other runtime. `api-server/src/e2e/resources/application-e2e.properties`
makes `mock` (vendor `none`, so no model credential) the installation default; the Story Design and Task Delivery copy
nodes are `ai` nodes. The mock runs `mock-agent.sh` underneath, which keeps the scenarios.

**The scenario comes from the prompt.** The directive is the first prompt line matching `^mock-runtime: `, written
`mock-runtime: <scenario> [args]`; the driver prepends `Run ID: …`, so it is never the first line. The adapter never
reads `config.json`: the request is the whole contract, and an adapter that reached past it would hide a field the
real adapters cannot rely on. A prompt carries per-node data through a path real runtimes also use, so no new field was
needed for the scenario.

**The request gained `iteration`.** It is `config.json .iteration`, a number, default 1. The scenarios that depend on
the node's iteration need it: `analyze` decides `planned` on iteration 2 and later, `gate_approve --escalate-after`
escalates once it is reached, and `flaky --succeed-after` succeeds on it. The one other place a runtime could get it is
`config.json`, which it must not read. The quota park does not use it to complete: the resumed execution's request
carries `resume_session`, and the mock completes on that. A `quota_park` request at iteration 2 or later with no
`resume_session` is a broken round trip, and the mock answers `error` instead of parking again.

**The driver calls `describe` once for every non-script node,** right after the PATH check and before any artifact
fetch. A failing `describe`, or one without a `capabilities` array, fails the node with "agent runtime `<name>` could
not describe itself". Three capabilities are optional and the driver degrades without them:

| Missing | The driver |
|---|---|
| `effort` | Does not pass an effort; logs it when the node set one. |
| `resume` | Runs every follow-up turn fresh with the original prompt prepended, even with no session id. |
| `quota_park` | Treats a quota stop as an error: the node fails. |

**A runtime that reports a quota stop should put text in `final_text`.** The driver's empty-result retry loop is keyed
on an empty `final_text`, so a quota stop with none is treated as an interrupted session and gets a follow-up turn,
which hits the exhausted quota again or completes a node that should have parked. Claude's quota result carries its
quota message and the mock's carries "mock quota exhausted; parking", so neither retries. Keying the loop on the
outcome would change Claude's retry behaviour and is left for a later decision.

**The catalog and `describe` must agree.** `agent-images/agent-base/test/test-runtime-catalog.sh` runs every shipped
adapter's `describe` and compares name and capabilities with its catalog entry in both directions (the catalog has no tiers). A runtime
present in both the production and the e2e catalog fails: the e2e one is a test addition, never an override.

**The real-Claude spec uses a `claude-code` project.** `e2e-claude-via-worker` runs on a seeded GitRepo whose runtime
is `claude-code`, passed as the `git_repo_id` input, because it must prove the Worker's model route with the real
adapter while the default is `mock`.

**Quota park is the mock's own capability.** The mock parks natively: `quota_exhausted`, `resume_at` now plus
`MOCK_RESUME_SECONDS`, then it completes on resume, validating the session id it is handed. The `e2e-quota-park`
template and `quota-park.spec.ts` drive it, so the driver's park, export, import and resume path has e2e coverage
without a real quota. The mock declares `quota_park`, `repo_sessions` and `resume` and not `effort`, so one runtime
exercises both the capability paths and a skip path. It declares `repo_sessions` only so the run-start preflight admits
the e2e copies that enable repo sessions; it implements no per-repo sessions.

## Rejected alternatives

- **The mock reads `config.json`.** Simplest for the scenario, but it makes the mock depend on a file the contract
  does not give a runtime, so e2e could pass while a real adapter has no way to learn the same fact.
- **New request fields for the scenario (`command`).** Widens the contract for a test-only need. A prompt directive
  uses data the request already carries.
- **Keep the mock a script node.** It never calls the runtime path, so `describe`, the request, the result file and the
  session round trip stay untested end to end.
- **Give the mock all five capabilities.** Every driver skip path would then run only in unit tests. Leaving `effort`
  off keeps one skip path live in e2e.
