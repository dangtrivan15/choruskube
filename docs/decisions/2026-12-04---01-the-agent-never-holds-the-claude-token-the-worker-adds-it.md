# The agent never holds the Claude token: the Worker adds it

**Status:** current; the pod environment it gives every AI node (Claude Code names for all runtimes) is superseded: the Worker sets only the neutral `CHORUSKUBE_MODEL_BASE_URL` and `JOB_SECRET`, and the Claude adapter maps them to `ANTHROPIC_BASE_URL` and the stand-in; the vendor-keyed names are recorded in [2026-12-10---01-the-worker-and-the-agent-speak-only-the-vendor-keyed-names](2026-12-10---01-the-worker-and-the-agent-speak-only-the-vendor-keyed-names.md); its grace period of the drain limit plus 30 s, and its cut of an activity still running when the drain ends, are superseded by [2026-12-11---01-an-agent-pod-outlives-its-node](2026-12-11---01-an-agent-pod-outlives-its-node.md): after the drain the Worker lets an activity in flight finish for up to 90 s, and the grace period must cover that too

## Context

The Claude OAuth token lives about a year. The requirement is that the agent can't read it, where
"the agent" means the model, every command it runs through its Bash tool, and every hook a repo
commits.

Until this entry the token sat inside the agent's pod. The Worker read it from its credentials
folder, or took it from the api-server at prepare, and handed it to the agent container: the
Kubernetes executor put it in the per-execution Secret the container reads with `envFrom`, the
Docker executor in plain `Env`. Claude Code strips `CLAUDE_CODE_OAUTH_TOKEN` from the environment
it gives its children. But the entrypoint, `claude` and every agent command run as uid 1000 in one
container, so any of them could read the token from `/proc/<pid>/environ` of the entrypoint or of
`claude`. This was verified on 2026-12-02 against the agent image.

The same stripping broke the repo sessions of
[2026-12-01---01](2026-12-01---01-multi-repo-runs-use-one-claude-session-per-repo.md). Claude Code
2.1.280 strips the token from the stdio MCP servers and hooks it starts, and
`${CLAUDE_CODE_OAUTH_TOKEN}` in an MCP config expands to an empty string. Every repo session's
`claude -p` started with no token, so every multi-repo run on the template versions that turn
repo sessions on failed at its first `ask_repos` call.

## Decision

**The real token never enters an agent pod, on any Fleet. The Worker keeps it in memory and adds
it to each model call the agent makes through the Worker.** This supersedes how
[2026-12-01---01](2026-12-01---01-multi-repo-runs-use-one-claude-session-per-repo.md)'s repo
sessions authenticate.

**What an AI node's pod gets** (`worker/activity/activities.go`). Script nodes get none of these.
- `CLAUDE_CODE_OAUTH_TOKEN` set to the execution's own `JOB_SECRET`. This is a stand-in: the pod
  already holds that secret, so handing it out again gives nothing away.
- `ANTHROPIC_BASE_URL` set to `<callback base>/api/v1/model/anthropic/<run_id>/<execution_id>`,
  where the callback base is `CALLBACK_URL` without `/api/v1/callback`, as for the GitHub token URL.
- `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`. Without it Claude Code opens direct connections to
  `api.anthropic.com` that carry the stand-in and fail. The base image sets it already; the Worker
  sets it too, for images an organization configures itself.

The real token goes into a per-run store in the Worker's memory
(`worker/modelproxy/credentials.go`), dropped after an hour unused. It is never in
`ExecutionParams`, `config.json`, a Secret, a container's environment, a log line or a Temporal
payload.

**The Worker's model proxy** (`worker/modelproxy/proxy.go`, with Anthropic's adapter in
`worker/anthropic/auth.go`, mounted at `modelproxy.RoutePattern(anthropic.Vendor)` on the callback
server beside the GitHub-token route). [The model proxy](../../worker/README.md#the-model-proxy)
in `worker/README.md` lists what it forwards and every status it answers. What it guarantees:
- It forwards a call only when the bearer verifies as the execution's secret and the execution is
  live (below). Claude Code's connectivity probe, `HEAD` or `GET` on `…/api/hello`, is answered
  locally without authentication and never forwarded.
- It forwards only a path under `/v1/` that cleans to itself, so an encoded dot-segment is refused
  rather than cleaned. Any other path gets 403 and is logged at warn level.
- It replaces `Authorization` with the run's token and drops `X-Api-Key`. Everything else passes
  through unchanged, both ways, and the reply streams back as it arrives.
- On an upstream 401 it re-resolves the run's token once. It retries the call only if the token
  changed, that is, was rotated mid-run.
- It never logs a header, a body or the token.

**The mechanism is vendor-neutral; Anthropic is its adapter.** The proxy is a credential-injecting
reverse proxy, split by dependency inversion in a ports-and-adapters shape. `worker/modelproxy`
holds the mechanism (stand-in verification, liveness, the path cleaning, the body cap, streaming
and the rejected-credential retry) and owns the port, `modelproxy.UpstreamAuth`, which says how a
pod presents its stand-in, what is answered locally, which paths go upstream, how the real
credential rides on a request and how upstream refuses it. Everything Anthropic-specific above,
the `Bearer` stand-in, the `api/hello` probe, the `/v1/` allowlist, replacing `Authorization` and
dropping `X-Api-Key`, and 401 as a refused token, is `anthropic.Auth`. It satisfies the port
structurally, so neither package imports the other, and `worker/run.go` wires them. A test fails if
the proxy's own code names a vendor, and the proxy's tests run against a fake adapter.

Supported clients are the base image's pinned Claude Code and images built on it. Any other
client must be Claude Code reached through `ANTHROPIC_BASE_URL`, calling only `/v1/` paths.
Claude Code strips the token and `ANTHROPIC_API_KEY` from the commands it runs, but not
`ANTHROPIC_BASE_URL`. So a repo's own Anthropic SDK call from inside the pod goes to the Worker and
gets 401; such calls are unsupported in an agent pod.

**Repo sessions get both values explicitly.** Claude Code strips `CLAUDE_CODE_OAUTH_TOKEN` from the
MCP servers it starts, so inherited environment is not relied on. `repo-session-lib.sh` writes
`--anthropic-base-url` into `mcp.json`, and `repo-session/server.mjs` sets
`CLAUDE_CODE_OAUTH_TOKEN` to `JOB_SECRET`, which does reach it, for every `claude -p` it starts.
The entrypoint prints `Claude: via Worker` and never prints the token or its length.

## Approaches considered

- **A. The Worker adds the token. Chosen.**
  - The token never enters a pod.
  - It builds on the Worker's existing pod authentication and the broker pattern of its
    GitHub-token route.
  - It works on every Fleet, Docker included.
  - Costs: every model call streams through the Worker, and restarts must not cut them. The first
    concern was that the Worker would become a bottleneck. On review, load is not the limit: each
    session holds at most one mostly idle stream. Restarts are the limit, and the drain and
    new-first rollout in [Restarts and drain](#restarts-and-drain) cover them.
- **B. A proxy sidecar in each agent pod.** Rejected.
  - The token would still enter the pod and its namespace's Secret.
  - On the Platform Fleet the guarantee would rest on sysbox containing DinD's root.
- **C. A second Linux user in the agent container.** Rejected: the container would have to start
  as root, and root could inspect every process in it.
- **D. A long-lived proxy service per organization namespace.** Rejected.
  - It exists only on the Platform Fleet, so other Fleets would still need B.
  - It needs caller authentication and permanent per-organization infrastructure.
  - It keeps the token stored in each namespace.

## Only a live execution's secret works

**The api-server decides whether an execution is live, on every Worker.** A call is admitted when
the api-server reports the execution `pending` or `running`. The list is an allowlist, so a status
added later fails closed. A positive answer is trusted for 60 s, keyed by run and execution
together: keyed by execution alone, a pod could name another run inside that window and be served
that run's token. So while the api-server can be reached, a finished execution's stand-in stops
working within 60 s on every Worker, the one that launched it included.

The proxy tells "not live" from "could not ask":
- **Not live:** the api-server reports another status, or refuses the execution with a 4xx. That
  is a 403, even on the Worker that launched the execution.
- **Could not ask:** a network error, a timeout, an api-server 5xx, or a 401, 408 or 429, which
  concern the Worker's own credential or load rather than the execution. That is a retryable 503,
  so an api-server blip during a Worker restart doesn't fail a live agent.

**The launching Worker's own record never admits on its own.** The pending cache holds each
execution this Worker launched, bound to its run, until the execution's callback completes or fails
it. An execution that ends without calling back (a heartbeat timeout, a deadline delete, a cancel,
a crash) stays in it. So the record is used only twice:
- a call naming a different run than the one the execution was launched for gets 403 before the
  api-server is asked;
- when the api-server can't be asked, an execution still in the record is admitted, and that
  admission is not cached, so the next call asks again. Any other execution gets the 503.

**What remains is a deliberate availability trade.** During an api-server outage, a launching
Worker keeps admitting the executions it launched and hasn't seen report back, including one that
has meanwhile ended without a callback, until the api-server answers again. In exchange, its
agents keep working through the outage.

The secret check splits the same way as liveness: a secret that doesn't match is a 401, a hash
the Worker couldn't recover is a 503. That split lives in `checkSecret`, which the existing
`verifySecret` wraps and `callback.SecretVerifier` hands to the model proxy, so the callback,
heartbeat and GitHub-token routes answer exactly as before.

**The hash cache is left alone.** `HashCache` keeps a finished execution's hash for the life of the
process. Dropping it at completion would also change how a late or retried callback and heartbeat
from that execution are answered. Liveness is checked by the model proxy itself instead.

## Re-resolving the token is an optional interface

A Worker that did not launch an execution, after a restart or as a second Worker of the Fleet,
does not hold its run's token. It re-resolves it through `credential.ClaudeTokenSource`
(`worker/credential/provider.go`), which `worker/run.go` finds by type-asserting the Worker's
`credential.Provider` and hands the proxy as its `modelproxy.CredentialSource`. The local provider
implements it by re-reading its own folder or environment. A Worker whose control plane attaches
the token implements it by asking the control plane.

It is not a `Provider` method because a binary embedding the `worker` module, such as a hosted
control plane's own Worker build, compiles against core's main branch. A new `Provider` method
would break that build the moment core merged, and the build could not add the method first,
since it has to compile against core both before and after. With an optional interface, the
embedding provider adds `ClaudeToken` ahead of core, and core picks it up when it lands.

The cost: a provider that doesn't implement it still compiles, and its Worker answers 503 to every
model call for a run it did not launch. A restart then fails running agents' model calls once
Claude Code stops retrying.

## Restarts and drain

**Two Workers of one Fleet can run at once.** Nothing one does revokes the other's credentials,
no loop does harm when it runs twice, and everything the callback server keeps in memory has a
path that works without it:

| Shared thing | What a second Worker does | Where |
|---|---|---|
| Registration | Each process registers under its own random instance id. Core's registrar keeps no Worker record and gives every Worker the same answer. A control plane that mints Worker credentials keys them on the instance id, and rotating one instance's credential expires only that instance's earlier one. | `worker/register.go`, `SingleFleetWorkerRegistrar` |
| Credential renewal | Each process renews only its own credentials. A blank answer keeps the live one. | `renewOnce`, `credentialCache` in `worker/run.go` |
| Temporal | Both poll the Fleet's task queue, and Temporal gives each task to one of them. A launched node's activity is completed by id, so either Worker can relay the pod's callback and heartbeats. | `fleetSupervisor.serve` in `worker/run.go`, `activityCompleter.resolve` in `worker/completer.go` |
| `HashCache` | On a miss the executor recovers the hash from the execution's Kubernetes Secret or container environment. | `checkSecret` in `worker/callback/handler.go`, `ResolveJobSecretHash` in each executor |
| `PendingCache` | On a miss, callbacks and heartbeats rebuild the activity's by-id address from the run and execution ids. The GitHub-token route and the model proxy ask the api-server; during an api-server outage the model proxy answers 503 instead of admitting the execution. | `worker/completer.go`, `runBinding` in `worker/run.go` |
| `CredentialStore` | On a miss the proxy re-resolves through its `CredentialSource`, which the Worker backs with `credential.ClaudeTokenSource`. | `Proxy.credential` in `worker/modelproxy/proxy.go` |
| Liveness cache | It only caches the api-server's answer. On a miss the proxy asks again. | `refuseUnlessLive` in `worker/modelproxy/proxy.go` |
| Loops | The renewal loop and the credential health monitor act only for their own process. The Kubernetes executor runs no loop, because each Job expires by its own TTL. The Docker janitor decides from labels on the daemon and tolerates an object already gone, so two janitors on one daemon apply the same rules. | `renewLoop` in `worker/run.go`, `worker/health.go`, `runJanitor` in `worker/executor/docker/docker.go` |

Rebuilding a predecessor's by-id address needs the Worker to serve exactly one Temporal namespace
(`reattachClient` in `worker/run.go`). A Worker serving several can't relay another Worker's
callbacks, whether the two overlap or one follows the other.

**Drain.** On shutdown the callback server stops accepting new connections and lets in-flight
requests finish for up to `MODEL_PROXY_DRAIN_TIMEOUT`, which defaults to 10 minutes, Claude Code's
own default API timeout (`worker/callback/server.go`, `worker/worker.go`). Before this entry it
waited 10 s. The server sets no read or write timeout, which would cut a streamed response short. A
call cut anyway fails with a network error, and Claude Code retries it.

What the drain does not cover:
- One `http.Server` serves callbacks, heartbeats, GitHub tokens and the model proxy. So a stuck
  callback connection can also hold the process's exit for up to the drain limit.
- New connections are refused from the moment shutdown starts. Claude Code retries a refused model
  call within the budget below, and a heartbeat is sent again on its next tick. A pod's final
  callback and a GitHub-token fetch are not retried.
- The process keeps polling Temporal until the drain ends, because `Run` stops its pollers after
  the callback server. A node it launches in that window works, since its pod's calls are served
  by whichever Worker answers. A synchronous activity still running when the drain ends is cut,
  and Temporal retries it after its timeout. Stopping the pollers first is a
  [follow-up](#follow-ups).

**Claude Code's retry budget bounds how long a restart may refuse calls.** Claude Code 2.1.280
retries a failed call 10 times, waiting min(500 ms · 2ⁿ⁻¹, 32 s) before retry n, plus up to 25%
jitter, so it gives up about 160–200 s after the first failure. A long drain therefore pays off
only when another Worker answers new calls meanwhile.

**So a Kubernetes Worker should roll out new-first:** `maxSurge: 1`, `maxUnavailable: 0`, a
readiness probe on the callback port's `/healthz`, and `terminationGracePeriodSeconds` of at least
the drain limit plus 30 s (630 by default). New calls then reach the new Worker while the old one
drains, and Claude Code's retry covers a call cut at the limit.

**A stop-first restart keeps the drain within the budget.** With a single Docker Worker or a
Kubernetes `Recreate` strategy, the old Worker refuses every new connection for its whole drain,
and the new one starts only after it exits. A 10-minute drain there would turn the old 10 s gap
into minutes of refused calls, longer than Claude Code retries. Such a deployment sets
`MODEL_PROXY_DRAIN_TIMEOUT` to about 90 s, leaving the new Worker over a minute to start within the
budget, with a stop grace period to match (120 s). Or it keeps Docker's default 10 s stop timeout,
which cuts the drain at 10 s, as before this entry. The default stays 10 minutes because it serves
new-first; Docker's and Kubernetes' default stop grace periods (10 s and 30 s) cut it short unless
an operator raises them. `worker/README.md` gives both setups.

## Accepted limit

An agent that can become root on the machine running the Worker can read the Worker's memory, and
the token with it. That happens:
- with the Docker executor and DinD, when the Worker shares the host;
- on a self-hosted Kubernetes cluster without a sandboxed container runtime, when the Worker runs
  on a node the agent can take over.

These are the operator's own machines. This is documented, with no runtime warning and no refusal.

**On the hosted Platform Fleet the guarantee rests on the sandboxed container runtime (sysbox).** A
namespace doesn't stop someone who has root on the node, and the Platform's Worker can share a node
with agent pods. So the guarantee holds as long as sysbox keeps agents from escaping to the node,
which is the boundary every tenant secret on that node already relies on. One escape on the
Worker's node would expose the token of every run active on that Worker. Pinning the Worker to
nodes that run no agents is not part of this decision, because it costs node capacity. It can be
added later.

## Rollout compatibility

Merging core deploys every image at once, but a run launched mid-rollout can pair a new Worker
with an old image, or the reverse.
- **New Worker, old image.** The old entrypoint sees a non-empty `CLAUDE_CODE_OAUTH_TOKEN` (the
  stand-in) and a base URL, and Claude Code honours both. The old image's repo sessions stay
  broken, as they were.
- **Old Worker, new image.** The pod gets the real token and no base URL, and the new image runs as
  before: the repo-session server sets the stand-in only when it is given a base URL
  (`agent-images/claude-code/test/repo-session/server.test.mjs`).

**An organization-owned Fleet whose operator hasn't upgraded its Worker.** The api-server chooses
the agent image and the template versions, so such a Fleet gets the templates that turn repo
sessions on while its Worker still puts the real token in the pod. There, multi-repo runs keep
failing at their first `ask_repos`, as before, and the token stays readable in the pod, until the
operator upgrades. `worker/README.md` says so. Nothing checks the Worker's version at registration;
a capability or version check there is the follow-up if Fleets run by other operators arrive.

## Not covered

- **Stopping the agent from using Claude.** It is a Claude session. It can make calls through the
  Worker while its execution runs, but it can't read or take the token.
- **Other credentials.** `JOB_SECRET` and the GitHub token the agent fetches stay agent-held by
  design.
- **Blocking agents' direct egress to Anthropic.** With the token out of the pod there is no threat
  left to close. Agents reach Anthropic through the general port-443 egress a deployment already
  allows for GitHub and package registries, and a customer's repo may legitimately call the
  Anthropic API with its own key.

## How it is checked

- `worker/modelproxy/proxy_test.go` covers, through a fake adapter, authentication, liveness, the
  path rules, pass-through, streaming, the rejected-credential retry and cancellation.
  `worker/anthropic/proxy_test.go` runs the proxy with `anthropic.Auth` for Anthropic's header and
  path rules, the 401 retry and that no token reaches a log; `worker/anthropic/auth_test.go` tests
  each `Auth` method. `worker/callback/server_test.go` covers the drain.
- `worker/activity/activities_test.go` checks what a pod launches with.
  `TestExecute_AINode_podGetsStandInAndBaseURL_notTheRealToken` asserts that an AI node's
  environment and credentials, which the executor writes into the pod and its Secret, carry the
  stand-in and base URL and never the real token; the script-node tests assert they carry neither.
- `agent-images/claude-code/test/live/repo-sessions-live.sh` authenticates exactly as a pod does,
  through a dev harness that serves the proxy alone (`worker/cmd/model-proxy-dev`). The real token
  lives only in the harness. Run it whenever the Claude Code pin moves.
- `web-ui/e2e/specs/claude-via-worker.spec.ts` runs a seeded AI node with the real Claude Code
  against a WireMock `/v1/messages` stub that accepts only the stack's test token, so the node
  completes only if the Worker added it. It asserts only the stub's side; that the pod's
  environment and Secret never hold the token rests on the activity test above.

## Follow-ups

- **Stop Temporal pollers before the drain.** `Run` in `worker/run.go` shuts the callback server
  down before its pollers, so a draining Worker keeps taking tasks. Under a stop-first restart a
  node it launches then finds no Worker answering its pod until the next one starts, and a
  synchronous activity it starts is cut when the drain ends and retried only after its timeout.
  Stopping the pollers first leaves new work to the next Worker.
- The version check at registration ([Rollout compatibility](#rollout-compatibility)) and keeping
  the Platform's Worker off agent nodes ([Accepted limit](#accepted-limit)).
