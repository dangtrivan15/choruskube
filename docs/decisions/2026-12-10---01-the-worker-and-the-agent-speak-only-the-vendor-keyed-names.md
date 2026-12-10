# The Worker and the agent speak only the vendor-keyed names, and the api-server follows

**Status:** current; its paragraph on a run that predates runtime selection and its rejected alternative "Backfilling
open runs" are superseded by
[2026-12-10---02](2026-12-10---02-runs-from-before-runtime-selection-are-backfilled-with-the-runtime-they-ran.md)

## Context

[2026-12-09---01](2026-12-09---01-a-project-picks-its-agent-runtime-and-the-worker-keys-credentials-by-vendor.md)
introduced vendor-keyed names beside the names they replaced and kept both readable, so that an old Worker, an old
agent image and an old api-server each kept working while the others upgraded. That compatibility has a price: every
legacy name is a place that still says one vendor's name in neutral code. This entry records the end state once the
legacy names are gone, and the order they had to go in.

## Decision

**The end state.**

- The Worker sends credential-health kind `anthropic` and reads only `MODEL_API_URL_<VENDOR>`,
  `model-credential-<vendor>`, `MODEL_CREDENTIAL_<VENDOR>` and the prepare response's `modelCredentials`.
- An agent pod gets `CHORUSKUBE_MODEL_BASE_URL` and `JOB_SECRET`; the runtime adapter maps them to whatever its model
  client reads.
- The driver refuses an agent node whose `config.json` names no runtime.
- The api-server accepts only `anthropic` as a health kind (a Worker posting `claude` gets a 400 naming the kind, never
  a 500) and sends only `modelCredentials`.

**The order: Worker side first, api-server second.** One core merge redeploys the Worker and any downstream api-server
in no guaranteed order. The side that sends the new names must already be running before the side that stops accepting
the old ones, or a Worker still sending `claude` registers against an api-server that refuses it. So the Worker, driver
and adapter change merges and deploys first; the api-server change merges after it has deployed. A Worker outside
the deploy (a self-hosted or organization-owned Fleet) must run a release that sends `anthropic` before its api-server
takes this change, or it is refused with 400 at registration and at every renewal.

**A run that predates runtime selection fails at its first agent node** with the non-retryable `NoAgentRuntime` ("the
run names no agent runtime (it predates runtime selection); start a new run"). Nothing backfills it.

**The vendor-neutrality check polices this.** Its `shim:` and `template:` reason prefixes are gone, since no allowlist
line needs them, and it also flags the tier names `opus`, `sonnet` and `haiku` wherever they sit between non-letters
(so `MODEL_OPUS` counts, `octopus` does not), case-insensitively.

## Supersedes

- [2026-12-08---01](2026-12-08---01-core-talks-to-an-agent-runtime-through-an-executable-contract.md): its whole
  Compatibility section (a missing runtime reads as `claude-code`; the neutral environment is optional).
- [2026-12-09---01](2026-12-09---01-a-project-picks-its-agent-runtime-and-the-worker-keys-credentials-by-vendor.md):
  its Compatibility section, the "What operators see" rows that describe legacy names, and its reason-prefix table.
- The end-state notes in
  [2026-11-10---01](2026-11-10---01-self-hosted-server-holds-no-credential.md) and
  [2026-12-04---01](2026-12-04---01-the-agent-never-holds-the-claude-token-the-worker-adds-it.md).

## Rejected alternatives

- **One combined PR.** An old Worker would meet a new api-server within one deploy wave and fail to register.
- **A read-time default runtime in the snapshot.** The same shim, moved to where the snapshot is read.
- **Backfilling open runs.** Rewrites run state to preserve a default nobody asked for; a new run is cheaper and honest.
- **Keeping the Claude adapter's "as found" environment fallback for running the image by hand.** Not a product path;
  live checks go through the dev model proxy.
