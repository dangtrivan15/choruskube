# A project picks its agent runtime, and the Worker keys model credentials by vendor

**Status:** current; its Compatibility section, the "What operators see" rows describing legacy names and its reason-prefix table (four prefixes; the allowlist now takes `data:` and `vendor:` only) are superseded by [2026-12-10---01-the-worker-and-the-agent-speak-only-the-vendor-keyed-names](2026-12-10---01-the-worker-and-the-agent-speak-only-the-vendor-keyed-names.md)

## Context

[2026-12-08---01](2026-12-08---01-core-talks-to-an-agent-runtime-through-an-executable-contract.md) made the agent
image's driver vendor-neutral, but the rest of the system still assumed one runtime and one model vendor. Launch
preparation asked "does this run use Claude" (`resolve(runId, runsClaude)`), the Worker read one credential file and
one upstream variable, the health monitor reported one kind, and nothing let a project say which runtime its agents
run. A second runtime could be added to an image, but nothing could select it, hand it the right credential, or refuse
a node it cannot serve.

## Decision

**Runtimes are a catalog, and a project picks one.** `executor.runtimes.<name>.model-vendor` and `.capabilities` name
each runtime, and `executor.default-runtime` (`EXECUTOR_DEFAULT_RUNTIME`) is the installation default. The catalog
ships one entry: `claude-code`, vendor `anthropic`, capabilities `effort`, `quota_park`, `repo_sessions`, `resume`,
`skills`. Runtime names and vendor ids match `^[a-z0-9][a-z0-9-]*$`; the vendor `none` means the runtime uses no model
and gets no credential. `GET /api/v1/agent-runtimes` lists the catalog and `software_project.runtime` (nullable)
holds the choice; null means the default.

**The runtime is fixed in `run.inputs` at run start.** The server writes `runtime` and `model_vendor` there, over any
client-supplied value. The graph snapshot is rebuilt live from the template and the run on every use, so a value read
from the project at that point would change under a run in flight when someone edited the project. `run.inputs` is the
one place the run's own data survives the rebuild. A run that started before this shipped has neither key and reads as
the installation default with its catalog vendor.

**A capability preflight refuses what the runtime cannot do.** Only `repo_sessions` is ever required, by a node whose
`config_overrides.repo_sessions` is `"true"` (any case) or JSON `true`. The check runs before the run is saved and
before the credential preflight, and answers 400 (`MissingRuntimeCapabilityException`). The other capabilities are
optional: the driver degrades without them.

**`launchesAgent` is one rule.** `ExecutorType.launchesAgent` is true for `ai` and `both` and false for everything
else. It replaces `!script`, so the `human` executor type no longer counts as launching an agent: a human node gets no
model credential, no model route and no model environment. That is a behaviour change, not a rename, and is the
correct reading of what a human node does.

**The Worker keys the credential plane by vendor.** Prepare resolves a credential by vendor
(`WorkloadAgentCredentialResolver.resolve(runId, modelVendor)`) and answers `modelCredentials` as a map keyed by vendor.
The Worker registers one adapter per vendor (`worker/vendors.go`: auth shaping, default upstream, health checker), reads
`MODEL_API_URL_<VENDOR>`, and reads the credential from `model-credential-<vendor>` or `MODEL_CREDENTIAL_<VENDOR>`. A
launched agent gets `CHORUSKUBE_MODEL_BASE_URL`, the proxy route for its vendor. Only the `claude-code` runtime also
gets the Claude Code environment (`ANTHROPIC_BASE_URL`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, the stand-in
`CLAUDE_CODE_OAUTH_TOKEN`); its adapter maps the neutral variable onto them. The pod still never holds the real
credential, as [2026-12-04---01](2026-12-04---01-the-agent-never-holds-the-claude-token-the-worker-adds-it.md) decided.
`config.json` carries `runtime` for every node.

**A script keeps neutral code neutral.** `scripts/check-vendor-neutrality.sh` fails when the api-server main sources,
the orchestrator and Worker Go sources (tests, `worker/anthropic` and the `worker/cmd/model-proxy-dev` harness excluded) or the driver name a vendor or its CLI.
A hit passes only through a line in `scripts/vendor-neutrality-allowlist.txt`, and a line that matches nothing fails
too. Each line's reason starts with one of four prefixes:

| Prefix | Meaning | Lifetime |
|---|---|---|
| `data:` | A vendor id or image name used as a value. | Permanent |
| `vendor:` | The vendor-adapter registration point. | Permanent |
| `shim:` | A compatibility shim from the table below. | Removed with the shim |
| `template:` | Prompt text and model aliases. | Moves with model tiers |

## Compatibility

Every renamed wire or operator name keeps its old form readable for a window, so a deployment configured with the old
names keeps working without a coordinated change. Each shim carries a `shim:` allowlist line, which is how removing it
later is found.

| Old | New | Who reads both |
|---|---|---|
| Health kind `claude` | `anthropic` | The api-server maps `claude` to `ANTHROPIC`; the Worker keeps sending `claude` for `anthropic` and the vendor id for any other vendor |
| Prepare field `claudeOAuthToken` | `modelCredentials` (`{"<vendor>": "<credential>"}`) | The Worker reads `modelCredentials[vendor]`, then `claudeOAuthToken` for `anthropic`; the api-server sends both, the old field only for `anthropic` |
| Worker env `ANTHROPIC_API_URL` | `MODEL_API_URL_ANTHROPIC` | The Worker, new name first |
| File `claude-oauth-token`, env `CLAUDE_CODE_OAUTH_TOKEN` | File `model-credential-anthropic`, env `MODEL_CREDENTIAL_ANTHROPIC` | The Worker, in order: new file, old file, new env, old env |
| A `config.json` or Temporal node without a runtime | Runtime `claude-code`, vendor `anthropic` | The driver and the orchestrator payload, for a peer that predates the field |

Java and Go APIs a downstream overlay compiles against are renamed in place (`resolve`'s second argument, the credential
kind); the paired downstream change lands the matching compile fix.

The health kind is reader-first, unlike the other rows. An api-server that predates this change refuses any kind name
but `claude` with 400, so a new Worker starting first would be refused on registration and renewal. The Worker therefore
sends `claude` for `anthropic` until the shim is removed; the removal order is the Worker switching to the vendor id
first, and only after that the api-server dropping the `claude` alias.

## What operators see

- A Worker keeps working on the old names: one with only `claude-oauth-token` still reads it.
- `scripts/setup.sh` and `scripts/oss-smoke.sh` write only `model-credential-anthropic`, and a Worker image older than
  this change reads only `claude-oauth-token`, so re-running setup needs a current Worker image.
- The e2e stack sets `MODEL_API_URL_ANTHROPIC` and mounts `e2e/credentials/model-credential-anthropic`.
- A project's runtime appears as a select in the project forms, defaulting to the installation default.
- A run whose template turns on repo sessions against a runtime without `repo_sessions` is refused at start with a
  message naming the runtime and the capability.
- A `human` node no longer gets a model credential or model environment (it did when the rule was `!script`).

## Rejected alternatives

- **Store the runtime on the template.** Templates are base-only seed data without mutation endpoints; the runtime is
  an installation and project choice, and a template that pinned one could not run on an installation that offers
  another.
- **A per-node runtime.** Nodes of one run share a workspace, a session layout and a log; mixing runtimes inside a run
  would let a resumed node meet a transcript written by a different runtime. One runtime per run keeps that out of
  scope.
- **Send only the new names.** A Worker or API server on the previous release would not understand them, and the two are
  deployed independently. Each name's reader moves first, so a rename ships as an old name that stays readable
  before any peer is asked to send the new one.
- **A Go-test-only neutrality check.** It would cover the Worker and orchestrator but not the Java sources or the bash
  driver, which is where vendor names crept in first. A script over `git ls-files` covers all three and fails in the
  same Gradle test run.
- **Read the runtime live from the project.** The snapshot is rebuilt on every use, so an edit to the project would change
  the runtime of a run already launched.
- **Allow vendor names by file alone.** A whole-file exemption lets new vendor references into an exempted file
  unnoticed. Each entry is a path pattern plus a line pattern, so what is permitted is named and a stale entry fails;
  a file that exists only to hold a shim may use a line pattern covering all its vendor words.
