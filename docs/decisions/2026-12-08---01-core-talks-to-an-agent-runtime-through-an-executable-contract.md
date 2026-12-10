# Core talks to an agent runtime through an executable contract

**Status:** current; its request table (no `iteration`) and its `describe` row ("Not called by the driver") are superseded by [2026-12-09---02-the-e2e-mock-is-a-second-agent-runtime](2026-12-09---02-the-e2e-mock-is-a-second-agent-runtime.md); its tier mapping is now what seeded templates name, see [2026-12-09---03-templates-name-a-model-tier-not-a-model](2026-12-09---03-templates-name-a-model-tier-not-a-model.md); its Compatibility section (a missing runtime reads as claude-code; the neutral env is optional) is superseded by [2026-12-10---01-the-worker-and-the-agent-speak-only-the-vendor-keyed-names](2026-12-10---01-the-worker-and-the-agent-speak-only-the-vendor-keyed-names.md)

## Context

`agent-images/claude-code/entrypoint.sh` held two things in one 1,300-line script. One was the neutral
lifecycle of a node: read `config.json`, pull inputs and the run log, clone and rebase each repo, build the system
prompt, verify the result, upload outputs, park on a quota stop, call back. The other was Claude Code itself: the
invocation and its flags, parsing its stream, the quota message, the transcript layout, the repo sessions. They shared
every variable, so nothing in the script could be reused for a second runtime, and the Claude-specific parts could not
be tested apart from the lifecycle.

Adding a runtime should be a new image layer with an adapter. It should not touch the api-server, the orchestrator,
the templates or the driver.

## Decision

**The entrypoint is a vendor-neutral driver, `agent-images/agent-base/entrypoint.sh`. A runtime is one executable on
PATH, `agent-runtime-<name>`, and the driver calls it only through subcommands with JSON files.** Claude Code is the
first runtime: `agent-images/claude-code/agent-runtime-claude-code`, with `quota-lib.sh`, `repo-session-lib.sh` and
`repo-session/` beside it. The driver sources none of them.

The runtime is `.runtime` in `config.json`. The driver checks that its name is well formed for every node. For every node but a
script node (an AI, human or both node) it also checks that `agent-runtime-<name>` is on PATH; a script node never calls a runtime. Both checks run before the
driver fetches any artifact, so a node naming a runtime its image lacks fails without side effects.

### Subcommands

| Subcommand | When the driver calls it | stdout | Exit code |
|---|---|---|---|
| `describe` | Not called by the driver; a test checks it. | `{"name","capabilities":[…],"tiers":{"deep","fast"}}` | 0 |
| `prepare --request F` | Once, after the clone, for every node but a script node, before the system prompt's workspace section. | This node's system-prompt section, which may be empty. On failure, a reason whose last non-blank line the driver reports. | 0 = ok. Non-zero fails the node before it runs. |
| `run --request F` | Once per attempt. | Empty; progress goes to stderr. | 0 whenever it wrote `result_file`, including an agent-side error. Non-zero means the adapter itself broke. |
| `finish --request F` | Once, inline at the end of the node, before the failure safety net, iff `prepare` succeeded. | Logs only. | Ignored. |
| `export-session --session ID --out-dir D` | On a quota park that has a session id. | The absolute path of the one file it wrote into `D`. | 0 = ok. Non-zero: the driver parks without a session. |
| `import-session --session ID --in FILE` | On a resumed execution, after the driver fetched the parked object to `FILE`. | The user-turn prompt that resumes the session. | 0 = ok. Non-zero: the driver starts a fresh run. |
| `reset` | Between two nodes served by one pod, on a runtime whose `describe` lists `reset`, and only then does the driver reuse the pod. | Empty. | 0 = ok, also when there is nothing to clear. Non-zero: the pod is not reused. |

A malformed call (a missing flag, an unknown subcommand) exits 64.

### Request

The driver writes `/tmp/agent-runtime/request.json` before every call. `prompt` is always a string: `""` for
`prepare` and `finish`. An empty `system_prompt_file`, `tier`, `effort`, `resume_session` or `progress_file` is JSON
`null`, as is `repos` when `config.json` has none; for `prepare` and `finish`, `system_prompt_file` and
`resume_session` are `null`.

| Field | Meaning |
|---|---|
| `prompt` | The node's prompt for this attempt. |
| `system_prompt_file` | The composed system prompt, written by the driver. |
| `tier` | `config.json` `.model`, verbatim; `null` when empty. |
| `effort` | `.effort`, verbatim; `null` when empty. |
| `max_turns` | A number, default applied. |
| `workdir` | `/workspace/repo` when it exists, else `/workspace`. |
| `extra_dirs` | The extra directories the runtime should be given: `/workspace/repo/*/` with a trailing slash for a multi-repo run, `/workspace/repo` for one repo, `[]` with no clone. |
| `repos` | `config.json` `.repos`, verbatim; `null` when absent. |
| `resume_session` | The session to resume, or `null`. |
| `repo_sessions` | `true` iff `.repo_sessions == true`. |
| `result_file` | Where `run` writes its result. |
| `progress_file` | `/tmp/agent-progress/progress.jsonl`; `null` if the driver exported none. |

### Result

| Field | Meaning |
|---|---|
| `outcome` | `completed`, `error`, `max_turns` or `quota_exhausted`. |
| `session_id` | The session, or `null`. |
| `final_text` | The runtime's final text, even when `outcome` is not `completed`; `""` when there is none. |
| `partial_text` | The last assistant text, or `""`. |
| `turns` | The turn count, or `null`. |
| `error` | The reason: always set for `error` and `max_turns` (the driver supplies one when it is empty); `quota_exhausted` may omit it, and the driver falls back to `quota exhausted`. `null` for `completed`. |
| `resume_at` | Integer epoch seconds, set iff `outcome` is `quota_exhausted`. |
| `cost_usd` | This attempt's cost. |

An unknown outcome, or `quota_exhausted` with no `resume_at`, is reported by the driver as an error.

### What the driver owns, what the adapter owns

- **The driver:** composing the system prompt; every retry and verification policy; the park protocol; the
  callback. Retry is keyed on an empty `final_text`, as it was.
- **The adapter:** the invocation and its flags; parsing the stream; MCP and settings files; delivering the system
  prompt; the tier mapping (`deep` is `opus`, `fast` is `sonnet`; any other tier reaches `--model` verbatim); the
  transcript layout and its redaction; the repo sessions, their runners and their cleanup; the mapping from the
  neutral env to Claude Code's.
- **Adapter state** lives under `${CLAUDE_RT_STATE:-/tmp/agent-runtime-claude-code}/` and
  `/tmp/agent-progress/repo-sessions`. The adapter never reads `/workspace/config.json`; everything it needs is in the
  request.

### Progress

The driver creates `/tmp/agent-progress/` and exports `AGENT_PROGRESS_FILE` before it starts the heartbeat loop.
`send-heartbeat` posts unconditionally while that file does not exist. Once it exists, it posts only when the total
line count of every `*.jsonl` under that directory, recursively, has changed. `run` truncates `progress_file` at its
start and may add `*.jsonl` files below the directory, so a runtime's sub-sessions show progress too.

## What was added to the first design, and why

A contract of `describe`, `run`, `export-session` and `import-session` could not carry today's Claude behaviour
unchanged. Each addition has a reason in what the old script did.

- **`prepare`.** The repo-session setup (state, MCP config, the system-prompt section) stays where it was in the
  node's order, a failure fails the node before anything runs, and the setup happens once rather than at every
  attempt. Its stdout is the section the driver places in the system prompt, so the driver holds no repo-session text.
  The driver captures stdout only: the adapter leaves a background progress tail on its stderr.
- **`finish`.** Stragglers (the repo sessions' processes) must stop before the failure safety net commits, and the
  cost summary must print once, not per attempt. It runs inline at the end of the node, not from the EXIT trap: an
  early exit ends PID 1, and with it the container and everything the adapter started.
- **`repos` in the request.** The adapter builds its repo-session state and MCP server arguments from each repo's
  name, path and URL, which only `config.json` holds.
- **`partial_text` in the result.** A failed node reports the last assistant text when there is no final one.
- **`--out-dir` on `export-session`.** The adapter names the file, so an object keeps `.jsonl` (one transcript) or
  `.tar.gz` (a bundle of repo sessions). Older images key on those suffixes when they restore a parked object.
- **`import-session` prints the resume prompt.** The sentence that resumes a session is the vendor's wording, so
  the driver carries none. When the import prints nothing, the driver uses a neutral sentence.
- **The progress-directory rule** above. The old heartbeat watched the root stream and the repo sessions' directory
  by name; a rule over a directory needs no runtime's names.

## Compatibility

- **A missing `runtime` means `claude-code`.** A Worker that predates the field launches no `runtime`. That default
  is the only vendor name in the driver, and it goes once every launch names its runtime.
- **The neutral env is optional.** `CHORUSKUBE_MODEL_BASE_URL` and `JOB_SECRET` are what a runtime maps to its
  vendor's env. When the base URL is set, the Claude adapter exports `ANTHROPIC_BASE_URL` from it and
  `CLAUDE_CODE_OAUTH_TOKEN` from `JOB_SECRET`. When it is not, both stay as the launcher set them, so an older Worker
  keeps working.
- **Project images built on an older `claude-code`** keep their own entrypoint until they rebuild. Nothing in the
  contract changes the Worker's launch, the callback or the artifact layout.

## What operators see

`error_message` wording changed in these cases only. Everything else is byte-identical.

- An error outcome: `<error> (after N attempts)`. For Claude this reads `Claude reported is_error (subtype=…[,
  terminal_reason=…])[: …] (after N attempts)`; `max_turns` carries the same text.
- A stream with no result event: `Claude produced no result (last subtype=none, exit=<rc>) (after N attempts)`.
- `the agent produced no result after N attempts`, only for outcome `completed` with an empty `final_text`.
- `agent runtime <name> could not prepare this node: <reason>`, including repo-session state and MCP config failures
  and the driver's own failure to create its directories.
- `agent runtime <name> reported outcome '<o>' without an error`, when an `error` or `max_turns` outcome carries no error.
- The quota fallback at the end of the node is `quota exhausted` when nothing else names a reason.
- From the driver's client of the contract, each followed by ` (after N attempts)`:
  `agent runtime <name> returned an unknown outcome '<o>'`,
  `agent runtime <name> reported a quota stop without a resume time`,
  `agent runtime <name> failed without a result (exit <rc>)`,
  `agent runtime <name> could not write its request`.

The quota reason stays `Claude quota exhausted; resuming at HH:MM UTC`.

## Rejected alternatives

- **A sourced adapter** (`source runtimes/<name>/adapter.sh`, defining fixed shell functions). The cheapest move,
  since today's functions lift out as they are. But the adapter shares every global with the driver, so the contract
  stays implicit and a second implementation cannot prove a boundary that does not exist.
- **Rewrite the driver in Go with a typed runtime interface.** Typed and unit-testable, but it rewrites the one path
  every run takes, and the script tests that pin it, all at once. It draws the same boundary this contract draws, so it
  stays possible later behind it.
- **Append the repo-session section at the end of the system prompt.** It would move the section after the
  triggering-task text it precedes today, changing the system prompt that Claude runs receive.
- **Per-run cleanup instead of `finish`.** A cleanup run from the EXIT trap does not run on an early exit that
  ends PID 1, and it would run after the safety net had already committed.
- **Keeping `REPO_SESSIONS_DIR` in `send-heartbeat`.** It names a runtime's private directory inside a neutral
  tool; the directory rule covers the same streams.
- **The adapter reading `/workspace/config.json`.** It would tie the adapter to the driver's config schema, and the
  mock runtime could not prove the request is the whole contract.
