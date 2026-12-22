# Worker

**Autopilot** decides what to do. An **Agent** does it. A **Worker** runs the Agent. A **Fleet** is the set of Workers.

A Worker is a Go process that polls one Temporal task queue and runs the agent steps it
claims there. It is the only part of ChorusKube that has to sit next to the compute — it owns
a workload executor itself (Docker or Kubernetes) and launches agent containers directly, so
wherever the Worker runs is where the work runs. The api-server is off this hot path: it only
records state — execution parameters before launch, the result the Worker reports back — and
holds no credentials; a self-hosted Worker holds its own.

## One Fleet

A Fleet is an addressable place work runs: a Temporal namespace plus a task queue. This
deployment has **exactly one**. Every Worker is told the same namespace and queue, which is
why nothing here needs a Fleet registry, per-Fleet credentials, or a way to move a Worker
between Fleets — there is nowhere to move it to.

That single Fleet is not a stripped-down mode; it is the whole concept at its smallest size.
Placing runs across several Fleets — separate queues per team, per customer, or per cluster,
with credentials issued and revoked per Fleet — is what the commercial control plane adds. It
does so by supplying its own implementation of two seams the api-server already declares
(`WorkerRegistrar` and `RunPlacementResolver`), not by replacing anything in this module. A
binary embedding this module supplies its own `CredentialPlane` the same way — this open-source
binary (`cmd/worker`) always passes the local one; see [Credentials](#credentials).

## Configuring which Fleet a Worker serves

Two paths, and a Worker picks whichever is configured. Registration wins if both are: a token
names a Fleet the server chooses, and locally set coordinates could name a different one.

### Register with the api-server

Set `FLEET_TOKEN`. The Worker POSTs to `/worker/register` at startup and is told its
namespace, queue, and Temporal credential; it re-registers periodically, which is also how a
credential is renewed and how a Fleet added after the process started gets picked up.

A registration response may also carry an endpoint for the Fleet it names — a control plane
that fronts Temporal with its own proxy can supply one — and a non-empty endpoint overrides
`TEMPORAL_ADDRESS`. A blank one falls back to `TEMPORAL_ADDRESS`; with neither set, the Worker
fails when it first tries to dial that Fleet, naming both sources so you know which to set.
Because the address is read when the Worker first dials a Fleet, a changed endpoint reaches a
running Worker only after it restarts. TLS stays this Worker's own setting (see
`TEMPORAL_TLS_DISABLED` under [Environment](#environment)), whichever source the address came
from.

Registration also settles the credential the Worker presents on the api-server's own
`/worker/**` routes, so nothing separate has to be configured for it. A server that mints one
returns it; this one does not, and the Worker keeps the `FLEET_TOKEN` it authenticated with.

The api-server compares the token against `WORKER_REGISTRATION_TOKEN`, so the two must match.
Leaving the server's side unset admits no Worker at all — registration fails closed rather
than leaving the endpoint anonymous on a server whose operator never set it.

Every registration call also reports the declared `Source` of this Worker's `CredentialPlane` —
`local` for this open-source binary — a required field with no default, so a Worker binary built
before this field existed cannot register until it is upgraded. This server has exactly one
Fleet, whose mode is a fact about the deployment rather than something to learn from whichever
Worker registers, so it keeps no record of what any one Worker declared; declaring
`control-plane` is refused with 409, since this server holds no credential to broker.

Registration also carries the Worker's latest credential-health report (see
[Credential health](#credential-health)) — another required field with no default, on the same
hard-cutover terms as the declared mode.

Use this path when you want one place to change the answer, or when you intend to grow into a
deployment that has more than one Fleet.

### When the server stops accepting the Fleet token

`FLEET_TOKEN` is read once, at start (see [Environment](#environment)). The Worker never
re-reads it, so picking up a new token — after it is rotated or revoked — takes a restart.

A server that stops accepting the token refuses every renewal. The Worker logs each one as
`fleet token renewal failed, will retry next interval: …` and retries on its next renewal
tick, at most a minute apart. It does not exit, so a process supervisor sees no failure.

Meanwhile it keeps serving its Fleets on the Temporal credential and the API-server
credential its last successful registration returned. That lasts until Temporal refuses the
Temporal credential (polls get no work) or the API server refuses the API-server credential
(workload prepare, complete and status calls fail). On a server that mints no API-server
credential, that credential is the Fleet token itself, so it is refused as soon as the token
is.

A Worker started, or restarted, with a token the server refuses exits at start with
`worker exited: resolve fleets: register: unexpected status …`, so under a restart policy it
crash-loops until it is given a token the server accepts.

Operators: watch for the renewal-failure log line, and restart every Worker on the new token
after the server's token changes.

### Configure the Fleet directly

Set `TEMPORAL_NAMESPACE`, `TEMPORAL_TASK_QUEUE` and `WORKER_INTERNAL_TOKEN`. The Worker serves
that one Fleet and never calls `/worker/register`, so it holds no Temporal credential. It
connects to Temporal without one, which suits a Temporal that runs no authorizer — the local
stack, or a self-hosted cluster where the frontend is not exposed.

`WORKER_INTERNAL_TOKEN` is the exception, and it is required: this path registers with nobody,
so nothing can hand the Worker a credential for the api-server's `/worker/**` routes. Without
it the process refuses to start, rather than presenting an empty bearer and failing one node
at a time.

Set it to the same value as the api-server's `WORKER_REGISTRATION_TOKEN`. Skipping registration
does not skip authorization: this server checks every `/worker/**` call against that one
configured secret, whether the presenter registered or not. A `WORKER_INTERNAL_TOKEN` that
differs satisfies the startup guard — which only asks that it is set — and then fails every node
with a 403, which is the failure the guard exists to prevent. Leaving the server's side unset
admits no Worker on either path.

This path never calls `/worker/register`, so neither the declared mode nor a credential-health
report goes anywhere — there is nowhere for either to go. The Worker reads `CREDENTIALS_DIR` the
same way on either path. Registration takes priority over these static settings whenever both
are configured.

Use this path when the answer is already known and constant, and a round-trip to ask for it
would only return what you configured.

## Reaching Temporal through a proxy

Every method below is on `temporal.api.workflowservice.v1.WorkflowService`.

| Method | When the Worker calls it | If refused |
|---|---|---|
| `GetSystemInfo` | when it dials | tolerated only as `UNIMPLEMENTED`; any other refusal and the Worker does not start |
| `DescribeNamespace` | when it starts, to read the namespace's capabilities | tolerated only as `UNIMPLEMENTED`, which leaves Worker heartbeats off; any other refusal and the Worker does not start |
| `PollActivityTaskQueue` | from two pollers, continuously, up to 70 s each | it never receives work |
| `RespondActivityTaskCompleted`, `RespondActivityTaskFailed`, `RespondActivityTaskCanceled` | synchronous activity results | the activity times out and retries |
| `RespondActivityTaskCompletedById`, `RespondActivityTaskFailedById`, `RespondActivityTaskCanceledById` | a launched node's result (AI or script), relayed from the workload's callback | the node times out |
| `RecordActivityTaskHeartbeat` | gate, issue and branch-cleanup activities | the activity's heartbeat times out |
| `RecordActivityTaskHeartbeatById` | a launched node's heartbeat relay, at most once a minute | the node's heartbeat times out |
| `ShutdownWorker` | when the Worker stops | tolerated |
| `RecordWorkerHeartbeat` | every 60 s, when the server advertises Worker heartbeats | `UNIMPLEMENTED` stops it quietly |

Never needed: OperatorService, the health and reflection services, and every other
WorkflowService method. That includes starting, signalling and terminating workflows, listing
namespaces, and polling for workflow tasks, workflow updates or Nexus tasks. A prefix match such
as `Poll*` would admit the last three, which is why one is not used here.

A proxy in front of Temporal must pass a Worker:

- TLS with a publicly trusted certificate, or a CA added to the Worker's system trust store
  (`SSL_CERT_FILE`/`SSL_CERT_DIR`);
- HTTP/2 end to end;
- no deadline under the SDK's 70 s long-poll;
- HTTP/2 keepalive pings allowed -- the SDK sends them every 30 s, even with no stream open;
- the `authorization` metadata passed through unchanged -- a Worker that holds a Temporal
  credential sends it as a bearer on every call.

`worker/temporal_methods_test.go` fails when the set of methods the Worker calls stops matching
this table, so a change to that set is an edit here.

## Reaching the API server through a proxy

A proxy in front of the API server must pass:

- every path under `/worker/**`;
- every path at or under `/internal/runs/{runId}/node-executions/{nodeExecId}`, including that
  bare execution path itself;
- the `Authorization` header unchanged;
- the query string unaltered, with no decoding and no redirect. The api-server's presign route
  carries an artifact's path inside a query parameter with every `/` escaped as `%2F`; a proxy
  that decodes the query or redirects an encoded-slash URL breaks every artifact read and write.

A proxy may refuse:

- the rest of `/internal` — nothing else under `/internal` is ever called from a Worker's network;
- a `/worker` or `/internal` request that carries no bearer credential. A Worker started with no
  token then sees the proxy's own refusal in its logs instead of the api-server's.

The Worker credential also arrives on the agent execution paths above, because the Worker forwards each agent's
call with its own credential. Only a pod launched before the agent API proxy existed calls the bare execution
path directly with its own job secret.

The two path shapes a proxy must pass are exactly where the api-server accepts a credential other
than the orchestrator's: the Fleet credential on every `/worker/**` call (see
[Configuring which Fleet a Worker serves](#configuring-which-fleet-a-worker-serves)), and an
agent's own job secret, which `InternalAuthFilter` accepts only at or under that agent's own
execution path.

## What a Worker's network must let out

Hosts are given by role, since each deployment names its own. A Fleet's outbound traffic — the
Worker's, its agents' and its container runtime's — goes to four roles:

- the configured `API_SERVER_URL`;
- the Temporal endpoint that registration returns, or the static `TEMPORAL_ADDRESS` when
  configured;
- the object-store host that presigned URLs name;
- the registry that the image names it is told to run carry.

| Caller | Destination | Protocol | What for |
|---|---|---|---|
| Worker | API server | HTTPS | `/worker` routes: registration and its once-a-minute renewal, the node-execution read, workload prepare and complete, the [warm-pod registry](#warm-agent-pods), status, logs, GitHub token scope |
| Worker | Temporal endpoint | gRPC over TLS on HTTP/2 | polling, results and heartbeats, as [Reaching Temporal through a proxy](#reaching-temporal-through-a-proxy) pins |
| Worker | GitHub API, Anthropic API, and the registry its own registry login names | HTTPS | the Fleet's own credentials: gate compares and merges, issues, branch cleanup, credential health checks, and agents' model calls through the [model proxy](#the-model-proxy) |
| Agent | API server | HTTPS | only from a pod launched before the Worker became the door: its own execution's `/internal` routes, directly |
| Agent | object-store host | HTTPS | presigned artifact reads and writes, with no credential |
| Agent | GitHub API | HTTPS | clone and push, pull requests |
| Agent | Worker callback port | HTTP inside the Fleet's network | completion, heartbeat, GitHub token, model calls, a warm pod's [session channel](#the-pods-session-channel), and every `/internal/runs/{run}/node-executions/{exec}/**` api-server call, which the Worker verifies and forwards with its own credential; not egress |
| Container runtime | image registry | HTTPS | the Worker, agent and DinD images, pulled with no login |
| Container runtime | Docker Hub | HTTPS | the default DinD image, when no other is configured |
| Agent and DinD workloads | the repo's own package and image sources | as the build needs | the customer's build, not listed here |

Nothing flows inward: the control plane never dials a Worker, and an agent reaches the Worker's
callback port inside the Fleet's own network.

## Environment

| Variable | Required | Purpose |
|----------|----------|---------|
| `TEMPORAL_ADDRESS` | static path, or when registration supplies no endpoint | Temporal frontend to dial. A registered Fleet may override it. |
| `API_SERVER_URL` | yes | api-server base URL, for registration and the workload executor. |
| `CALLBACK_URL` | yes | Where a launched agent container reports its result. Its root (without `/api/v1/callback`) is also every agent's `api_server_url`: `/internal/` there is the agent API proxy, so agent pods must be able to reach it. |
| `FLEET_TOKEN` | one of | Selects registration. Must match the server's `WORKER_REGISTRATION_TOKEN`. Read once at start; a new value takes a restart — see [When the server stops accepting the Fleet token](#when-the-server-stops-accepting-the-fleet-token). |
| `TEMPORAL_NAMESPACE`, `TEMPORAL_TASK_QUEUE` | one of | Select the static single Fleet. |
| `WORKER_INTERNAL_TOKEN` | static path | Authenticates this Worker on the api-server's `/worker/**` routes. Must equal the server's `WORKER_REGISTRATION_TOKEN`. Ignored when registering. |
| `TEMPORAL_TLS_DISABLED` | no | Set `true` for a Temporal that serves plaintext gRPC. |
| `WORKER_CAPABILITIES` | no | `key=value,key=value` pairs this Worker reports about its own infrastructure at registration. Default empty. A server that records required capabilities on a Fleet refuses a Worker that does not report them. |
| `EXECUTOR_TYPE` | no | `docker` (default) or `k8s` — which executor this process builds at startup. Any other value fails startup. |
| `WORKLOAD_RETENTION` | no | Go duration (e.g. `1h30m`); default `1h`. How long a finished workload (Kubernetes Job, Docker container/sidecar/volumes) is kept before its executor removes it. Floored at the node's own heartbeat timeout plus 2 minutes — never set it below that, or the configured value is silently stamped up to the floor. An unparseable or non-positive value fails startup. Applies to whichever executor `EXECUTOR_TYPE` selects. |
| `WORKER_CALLBACK_PORT` | no | Port the callback server listens on for agent completion/heartbeat callbacks. Default `9090`. |
| `CREDENTIAL_SOURCE` | — | Removed: this Worker always holds its own credentials. The Worker refuses to start while it is set. |
| `CREDENTIALS_DIR` | no | Folder the local credential plane reads. Default `/etc/choruskube/credentials`. |
| `GITHUB_API_URL` | no | GitHub API root for the Worker's own GitHub calls (gate compares and merges, run-branch cleanup, roadmap issue filing and closing). Default `https://api.github.com`. |
| `MODEL_API_URL_<VENDOR>` | no | A model vendor's API root; `<VENDOR>` is the vendor id upper-cased with `-` as `_`, so `MODEL_API_URL_ANTHROPIC`. The [model proxy](#the-model-proxy) forwards that vendor's calls here, and the credential health check reads the vendor's credential against it. Default `https://api.anthropic.com` for `anthropic`. |
| `ANTHROPIC_API_URL` | — | Removed: set `MODEL_API_URL_ANTHROPIC` instead. A Worker that still sets only the old name sends model calls, and its credential health check, to the vendor default. |
| `SESSION_IDLE_LIMIT` | no | Go duration in whole seconds (e.g. `90s`); default `5m`. How long a [warm pod](#warm-agent-pods) waits for its run's next node before it ends itself. The Worker launches each pod with it, as `CHORUSKUBE_SESSION_IDLE_SECONDS`, and adds it to the pod's deadline. A pod reads it once, at launch, so a new value reaches only pods launched after a restart. An unparseable, non-positive or fractional-second value fails startup. |
| `MODEL_PROXY_DRAIN_TIMEOUT` | no | Go duration; default `10m`, Claude Code's own default API timeout. How long shutdown lets in-flight requests, model calls included, finish. The default suits a new-first rollout; a stop-first Worker keeps it near `90s` — see [Restarts and rollouts](#restarts-and-rollouts). An unparseable value fails startup. |

`TEMPORAL_TLS_DISABLED` is opt-in so a deployment against a TLS Temporal cannot lose TLS by
omission. It is only needed when a Fleet carries a credential: the Temporal SDK turns TLS on
whenever credentials are present, whatever they contain. A Worker with no credential — the
static path, or a registration that returned an empty token — presents none at all and dials
plaintext without it.

Every workload call a Worker makes to the api-server names its run in the path — registration is
the exception, and it precedes any run — so the server is in a position to decide per run whether
the presenting credential may act on it. That decision is the server's; the path shape only gives
it something to decide on. What a credential actually reaches depends on which one it is — and on
this deployment every Worker presents the same `WORKER_REGISTRATION_TOKEN`, whether registration
handed it back or the operator configured it directly, so it is one shared value, not a per-Worker
one. A server that mints a credential per registration returns it in the registration response and
the Worker presents that instead.

## Credentials

An agent pod fetches its GitHub token from the Worker that launched it
(`GET /api/v1/github-token` on the callback port, authenticated with the pod's own job secret and
refused unless the execution belongs to the run it names and the api-server records it as `pending` or
`running`), so the Worker decides where the token comes from. One exemption is deliberate: while the api-server cannot
answer, a node this Worker launched still gets its token, as it still gets its model calls, so an outage does not cut a
live agent off from GitHub. Any other node gets a retryable 503 until the api-server answers.

| Credential | Where it lives | In the agent's pod or container? |
|------------|----------------|----------------------------------|
| Claude token | The Worker: read from its credentials folder or environment, or attached by its control plane, and kept in memory per run, dropped after an hour unused. | Never. The pod holds the execution's `JOB_SECRET` as a stand-in, and the Worker adds the real token to each model call — see [The model proxy](#the-model-proxy). |
| GitHub PAT or App key | The Worker's credentials folder or environment, or its control plane. | The App key never. The pod fetches a token per run from the Worker: an App installation token narrowed to the run, or the PAT itself. |
| Registry login | The Worker's credentials folder or environment, or attached by its control plane. | Yes, when one is set: as the pod's image pull secret and its Docker client config (`DOCKER_CONFIG`). |
| `JOB_SECRET` | Generated by the Worker for each execution; the Worker keeps only its hash. | Yes. It is the pod's own identity on the Worker's callback port and on its execution's `/internal` routes. |
| Fleet token, API-server credential, Temporal credential | The Worker's environment and memory. | Never. |

This open-source binary always runs the **local** credential plane: it reads one set of
credentials from `CREDENTIALS_DIR` and mints GitHub App tokens itself. It has no notion of a
tenant, so every run on the Worker gets the same credentials — use it only for a Worker that
serves a single tenant's own Fleet. A binary embedding the `worker` module may supply its own
`CredentialPlane` around a `credential.Provider` of its own, declaring a different `Source` at
registration; this is the seam a hosted control plane's own Worker build uses to hold nothing and
ask its control plane for each run's token instead.

Why the mode is declared rather than detected, and why the local plane must never serve more than
one tenant: [2026-10-13---02](../docs/decisions/2026-10-13---02-data-plane-credential-rule.md).

A `local` GitHub App token covers only the run's own GitHub repositories and the fixed run
permission list (`contents`, `pull_requests`, `issues` and `workflows` write; `actions`, `checks`,
`metadata` and `statuses` read) — never the whole installation. The Worker fetches the scope for
each token request from the api-server's scope route, carrying no credential itself, and never
hardcodes the permission list. The App's installation must be on the account that owns the run's
repositories, with each of them in its repository selection — one outside the selection fails the
whole mint for its run. See [2026-10-18---01](../docs/decisions/2026-10-18---01-minted-app-tokens-narrowed-to-the-run.md).

`local` reads these files on every use, so a rotated secret needs no restart. Anything the
folder does not hold falls back to the environment. One precedence applies — folder before
environment, then PAT before App — so a GitHub credential is the first of: the folder's
`github-pat`, the folder's `github-app/`, `GITHUB_PAT`, the `GITHUB_APP_*` variables. A
credential of either kind in the folder therefore beats any in the environment, and a stray
variable cannot override a mounted secret.

The Worker also uses the run's own token itself, not only to hand to the agent pod: to merge a
gate's pull requests, to delete a completed run's branch once it is confirmed not ahead of its
repo's default branch, and to file the GitHub issues a gate's approved roadmap extension asks for
(an issue per new task, deduplicated by a hidden key so a retried step never files one twice).
Beside a run's branch it deletes the run's Task branches (`choruskube-run-<runId>-task-<taskId>`):
a completed run's merged Tasks' branches whatever they compare as, even when GitHub already
deleted the run branch on merge, and any other only when it is not ahead of the default branch
and the run branch was found. Only a completed run is cleaned up, so a blocked run keeps all its
branches. The merge and branch-deletion calls need Contents read/write on the repository; filing issues needs
Issues read/write — the local credential must carry it too, since the Worker files with whatever
credential it holds. Every GitHub request the Worker makes identifies itself with
`User-Agent: choruskube-worker`.

| File under `CREDENTIALS_DIR` | Environment fallback | Purpose |
|------------------------------|----------------------|---------|
| `github-pat` | `GITHUB_PAT` | A personal access token, used as is. Wins over a GitHub App from the same source (folder or environment). Cannot be narrowed; prefer a fine-grained PAT limited to the repositories runs use. |
| `github-app/app-id`, `github-app/installation-id`, `github-app/private-key.pem` | `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY_PATH` (a path to the PEM) | A GitHub App; the Worker mints installation tokens and reuses one until 5 minutes before it expires. All three are required. |
| `model-credential-<vendor>` (e.g. `model-credential-anthropic`) | `MODEL_CREDENTIAL_<VENDOR>` (e.g. `MODEL_CREDENTIAL_ANTHROPIC`) | The model credential the Worker adds to agents' model calls for that vendor; it never enters a pod. Required for AI nodes whose runtime uses the vendor; a `local` Worker never uses one from the api-server, which on a self-hosted install holds none. The file is read before the env. |
| `claude-oauth-token` | `CLAUDE_CODE_OAUTH_TOKEN` | Removed: rename the file to `model-credential-anthropic`, or set `MODEL_CREDENTIAL_ANTHROPIC`. A Worker that holds the token only under an old name has no Claude token, and its AI nodes fail before launch. |
| `registry/host`, `registry/username`, `registry/password` | `REGISTRY_HOST`, `REGISTRY_USERNAME`, `REGISTRY_PASSWORD` | Registry login for the agent image. Optional — none means an anonymous pull; all three or none. |

This Worker launches only with what it holds; an AI node with no Claude token fails before
launch with a message naming this folder. A Worker running a plane that holds nothing of its own
launches with what its control plane attaches instead, and fails the node the same way when none
is attached.

### The model proxy

An AI node's pod never holds the Claude token
([why](../docs/decisions/2026-12-04---01-the-agent-never-holds-the-claude-token-the-worker-adds-it.md)).
It launches with `CHORUSKUBE_MODEL_BASE_URL`, the proxy route below for the run's model vendor,
whenever the runtime has a vendor, and with the execution's own `JOB_SECRET`; a script or human
node gets no base URL. The Worker sets nothing named for a vendor: the runtime's adapter in the
image maps those two values onto what its client reads. The base URL is
`<callback base>/api/v1/model/<vendor>/<run_id>/<execution_id>`, where the callback base is
`CALLBACK_URL` without `/api/v1/callback`.

Claude Code then sends every model call to the Worker's callback port, where the proxy:

- answers `HEAD` and `GET` on `…/api/hello`, Claude Code's connectivity probe, itself and without
  authentication;
- admits a call only when its bearer is the execution's own secret and the api-server reports the
  execution `pending` or `running`. A positive answer is trusted for 60 s, so a finished
  execution's stand-in stops working within 60 s on every Worker. When the api-server can't be
  asked, the proxy admits an execution this Worker launched and hasn't seen report back, without
  caching that, and answers 503 for any other. So during an api-server outage the launching Worker
  keeps admitting its own unreported executions, by design;
- forwards only paths under `/v1/` to the vendor's API root (`MODEL_API_URL_ANTHROPIC`), replacing `Authorization` with the
  run's token and dropping `x-api-key`. The method, query, body and every other header pass
  through, and the response streams back unbuffered with Anthropic's status and body;
- refuses any other path with 403, logged at warn level as `model proxy: blocked path`;
- refuses a request body over 32 MiB with 413;
- logs each call's vendor, run, execution, method, path, status and duration, and never a header,
  a body or a token.

| The proxy answers | When | Retry? |
|-------------------|------|--------|
| 400 | the run or execution id in the path is malformed, or the request body can't be read | no |
| 401 | the bearer is missing or is not the execution's secret | no |
| 403 | the api-server reports the execution not live or refuses it, the execution belongs to another run, or the path is not under `/v1/` | no |
| 413 | the request body is over 32 MiB | no |
| 503 | the Worker could not check (api-server unreachable for an execution it did not launch, the secret's hash not yet recoverable) or has no token for the run | yes |
| 502 | Anthropic unreachable | yes |
| anything else | Anthropic's own answer, passed through | as Anthropic's |

The api-server names an agent runtime and model vendor on every run, and backfills the runtime
for runs created before runtime selection. A node that still names neither, sent by an api-server
older than runtime selection, fails before prepare with the non-retryable `NoAgentRuntime`.

A Worker that did not launch the execution, after a restart or as a second Worker of the Fleet,
re-resolves the run's token: the `local` plane re-reads its folder or environment, and a Worker
whose control plane attaches the token asks the control plane. An embedding binary's `credential.Provider`
supplies this by also implementing `credential.ModelCredentialSource`; one that doesn't answers 503
for every run it did not launch. On an upstream 401 the proxy re-resolves the token once, and
retries the call if the token changed.

**Anthropic is one adapter.** The proxy itself (`worker/modelproxy`) names no vendor. What is
Anthropic's — the stand-in as a `Bearer` value, the `/v1/` allowlist, the `api/hello` probe,
dropping `x-api-key`, and 401 as a refused token — is `anthropic.Auth` in `worker/anthropic`, which
the Worker mounts at `/api/v1/model/anthropic/`. Another vendor would be one more adapter and mount.

**Supported clients.** The base agent image's pinned Claude Code, and images built on it. Any other
image must run Claude Code reached through the base URL its adapter sets, calling only `/v1/` paths. A call to
another path fails with 403 and shows in the Worker's log.

An agent image must be built `FROM` a `claude-code` image that carries the runtime adapter
(`agent-runtime-claude-code`). An older one reads only the Claude Code names the Worker no longer
sets, so its agent exits before calling back and the node shows only a heartbeat timeout. Rebuild
such an image on a current `claude-code`.

The adapter's `ANTHROPIC_BASE_URL` also reaches every command the agent runs: Claude Code strips
`CLAUDE_CODE_OAUTH_TOKEN` and `ANTHROPIC_API_KEY` from its children's environment, but not the base
URL. So a repo's own Anthropic SDK call made inside the pod, from its tests or scripts, goes to the
Worker and gets 401. Such calls are unsupported in an agent pod.

**An organization-owned Fleet whose Worker predates the model proxy.** The api-server chooses the agent
image and the template versions, so an un-upgraded Worker can be handed templates that run repo
sessions. Its pods still carry the real token and no base URL, and Claude Code removes the token
from the repo-session server it starts. So multi-repo runs on that Fleet fail at their first
`ask_repos`, and the token stays readable in the pod, until the operator upgrades the Worker.
Nothing checks the Worker's version at registration.

**What it does not stop.** An agent that becomes root on the Worker's machine can read the token
from the Worker's memory: with the Docker executor and DinD, when the Worker shares the host, and
on Kubernetes without a sandboxed container runtime, when the Worker runs on a node the agent can
take over. See [SECURITY.md](../SECURITY.md).

### Credential health

A Worker holding its own credentials checks each one it holds — the GitHub App or PAT, the
Claude token, and the registry login — at startup, before the first registration call, and then
every 5 minutes without a run. Each check is the lightest authenticated read its service offers:
an App is checked by looking up its installation with the App's own key, minting nothing; a PAT
by `GET /user`; a Claude token by `GET /v1/models`; a registry login by a Docker Registry v2
auth ping. The kinds are checked concurrently and every read is bounded by a 10-second timeout,
so the startup check — and the first registration it precedes — waits at most that long. A
failing check is logged and never fails registration or a run, and a credential rotated in the
folder in place is picked up by the next check.

Each result names the credential kind, a status, a short detail, and when it was checked. The
status is one of `VALID`, `EXPIRED` (any rejected credential), `INSUFFICIENT_PERMISSIONS`,
`UNREACHABLE` (the check itself could not be made — a network error, a timeout, or an
unexpected server error), or `NOT_HELD` (this Worker holds nothing of that kind). A Worker running
a plane that holds no credential of its own reports every kind `NOT_HELD`, with no outbound call
at all. A result never carries any part of a secret.

Repository reachability is a property of a run, not of the credential alone, so it is checked
separately: on a run's first use of a PAT, the Worker reads each of the run's repositories once
and fails the step naming any it cannot reach, with GitHub's status or why it could not check.
An App credential gets no separate check — its mint is already narrowed to the run's
repositories, and when GitHub refuses that mint because one falls outside the installation's
selection, the Worker's error lists every repository requested, since GitHub's refusal names
none (see [Credentials](#credentials) above).

### GitHub work outside a run

`CloseTaskIssue` closes a done Task's linked GitHub issue. It runs on the Fleet's own task queue,
but for a workflow whose id names a Task (`choruskube-task-issue-close-<taskId>`) rather than a
run (`choruskube-run-<runId>`). It still fetches its GitHub token keyed by the Task's latest run
id, so every workload call still names its run in the path. Closing needs Issues write, as filing
does.

No deadline bounds how long the step waits for a live Worker to pick it up; retries are bounded
only once one runs it. GitHub's non-retryable answers — 404, 403, 410 or 422, for example — end the
step without retry, and the issue stays open.

## Warm agent pods

A node runs on a warm pod of its run when one can be claimed. Otherwise the Worker launches a new pod, which serves
this node first and can then serve the run's later nodes, one at a time. A pod belongs to one run and ends itself
after `SESSION_IDLE_LIMIT` (default 5 minutes) with nothing to do. Why, what is cleaned between nodes, and what is
not isolated are in [the warm-pod decision](../docs/decisions/2026-12-11---01-an-agent-pod-outlives-its-node.md).

The Worker runs sessions only when its executor implements `executor.SessionExecutor`. Both executors here do. A
wrapping executor that does not forward that interface keeps one pod per node. At startup the Worker logs
`warm-pod sessions` with `enabled` true or false.

Both executors start the agent container as root, with every capability dropped but `CHOWN`, `DAC_OVERRIDE`,
`FOWNER`, `KILL`, `SETUID` and `SETGID`, and with no privilege escalation. The pod's session loop, its first process,
runs every node as the image's agent user, uid 1000, so a node cannot read the loop's session token, signal the loop
or reach its state. See [the agent-user decision](../docs/decisions/2026-12-11---03-a-node-runs-as-the-agent-user-under-a-root-session-loop.md).
An image built before its loop dropped to uid 1000 runs its old entrypoint as root until it is rebuilt, and an AI
node on Claude Code then fails, because Claude Code refuses to skip its permission prompts as root.

For each agent or script node, the node activity:

1. prepares the node through the api-server, as before;
2. claims a pod of the run that has the same launch spec (image, Docker-in-Docker and its image, memory requests,
   memory ceiling exemption, namespace, service account, runtime, and the registry login's host and user), has said
   hello, is `cleaning` or `idle`, and was heard from within the last 60 s. The claim writes the node's `config.json` and env into the registry, never its `JOB_SECRET`;
3. waits up to 60 s for the pod to acknowledge the work. It then moves the pod's deadline to now + the node's timeout +
   `LogGrace` + the idle limit, and reports the pod and the node secret's hash in `workload/complete`;
4. without an acknowledgement, abandons the claim, deletes that pod and launches a new one. With no pod to claim, it
   launches straight away.

A pause or cancel is a workflow signal that ends the claimed session through `DeleteAgentJob`; the workflow never
cancels the activity. The wait stops because each poll reads the registry and sees the session ended for this node,
so the activity fails at once, without retry, and launches nothing. The wait's heartbeat only keeps the activity alive
and delivers a Temporal-level cancel or the workflow's end.

A pod's first node gets its `config.json` at launch. The pod mints a node's secret when it holds none and
acknowledges every node's secret by its sha256 alone. In this release the Worker still mints a pod's first node's
secret, and the pod runs that node on it. The callback, heartbeat, GitHub-token, model-proxy and agent API
routes verify a node's secret against that hash like any other. A Worker process that has not cached it, such as
another replica or one that restarted, reads it from the api-server, and accepts it only while the node is `pending`
or `running`. Until `workload/complete` records a pulled node's hash, that Worker takes it from the session the node
acknowledged, while the session is still busy with that node. A later node on the same pod may hold an earlier node's
secret, so a finished node's secret stops working:

- on a Worker process that finished the node, at once and without asking anyone: after its callback has completed the
  activity, or failed it for an empty result, after a callback refused as already finalized, or after
  `DeleteAgentJob`. The refusal covers the execution even when that process never cached its hash. It lasts 24 h,
  unless a new launch or handover of the execution on that process lifts it sooner;
- on any other process, within a minute of the api-server recording the finish, because a process checks a cached hash
  with the api-server again once it is a minute old. While the api-server cannot answer, a process keeps accepting a
  hash it has already verified, so an outage does not fail live nodes.

`DeleteAgentJob` on a node that ran on a warm pod ends the session and deletes the whole pod, unless a claim has
already bound the pod to a later node. `FetchPodLogs` returns the pod's log tail. The session loop prints
`session-loop: running node <id>` before each node it pulls.

### The pod's session channel

The pod's session loop calls these on the Worker's callback port, with three headers: `Authorization: Bearer <session
token>`, `X-Choruskube-Session: <session id>` and `X-Choruskube-Run: <run id>`. The Worker launched the pod with
the token and the id in `CHORUSKUBE_SESSION_TOKEN` and `CHORUSKUBE_SESSION_ID`. The loop keeps both from the nodes it
runs.

| Route | What it does | Answers |
|---|---|---|
| `POST /api/v1/session/hello` | The loop is up. Only a session that said hello can be claimed. | 204; 409 when the session is over, and the loop then exits without running its first node, which was stopped |
| `GET /api/v1/session/work` | Long-poll for the next node, held up to 30 s and answered as soon as a claim hands the pod work. The hold is also the idle clock's granularity: the loop checks its idle limit between polls, so a pod ends up to about 30 s after the limit, not at it. | 200 `{nodeExecutionId, config, env}`; 204 nothing yet; 410 the session is over or the run finished |
| `POST /api/v1/session/ack` | Body `{nodeExecutionId, jobSecretHash}`: the pod took the work, with the hash of the secret it minted for it. The first node is acknowledged too. | 204; 409 when the claim was taken back, or for a first node whose secret the loop minted, when the session ended before the pod started, and the loop then exits without running it; 410 when the session is over, with the same exit. With a secret the pod was launched with, the loop logs the refusal and carries on (hello's 409 then ends it) |
| `POST /api/v1/session/release` | Clean-up is done: `cleaning` → `idle`. | 204; 409 when a claim bound the pod during clean-up, or the session ended |
| `POST /api/v1/session/end` | The pod ends its own session: idle too long, after a node that failed, or unable to clean up. | 204; 409 when a claim bound it first, and the loop then pulls that work |

Every route answers 401, the same for any reason, to missing headers, a token that does not hash to the session's, or
a session the api-server does not know for that run, such as one whose run was deleted. The loop treats a 401 as final
and exits, because its token never rotates. A route answers 503 when the Worker cannot read the session from the
api-server, and 502 when it cannot relay a step. A Worker trusts a verified token hash for 30 s. Each authenticated call also records that the
pod was seen, which keeps it claimable.

The Worker relays each step to the api-server with its own credential, on these run-scoped routes under
`/worker/runs/{runId}`. They pass any proxy that passes `/worker/**`.

| Route | Called when |
|---|---|
| `POST agent-sessions` | the Worker launched a pod for a node, registered busy with that node |
| `POST agent-sessions/claim` | a node looks for a pod to run on; 204 when none can be claimed, 400 for work whose env holds `JOB_SECRET` |
| `GET agent-sessions/{id}` | the handover waits for the acknowledgement, the session channel verifies a token or serves `/work`, or a Worker reads a pulled node's hash that `workload/complete` has not recorded yet |
| `POST agent-sessions/{id}/hello`, `…/ack`, `…/release`, `…/end` | the pod's own steps, with its token's hash |
| `POST agent-sessions/{id}/abandon` | a handover timed out |
| `POST agent-sessions/{id}/finished` | the pod's node called back; a node that failed, returned an empty result or parked on its quota ends the session |
| `POST agent-sessions/{id}/touch` | the pod called its session channel |
| `PUT agent-sessions/{id}/deadline`, `PUT agent-sessions/{id}/pod` | the deadline moved; the launched pod's name is known |
| `GET node-executions/{nodeExecId}/agent-session` | `DeleteAgentJob`, `FetchPodLogs` or a callback looks up a node's pod, or a Worker looks for a pulled node's hash |
| `POST node-executions/{nodeExecId}/agent-session/end` | `DeleteAgentJob`, or a launch that failed |

`GET node-executions/{nodeExecId}` also carries the node's `jobSecretHash`, read by a Worker process that has not
cached it.

## Restarts and rollouts

On SIGTERM the callback server stops accepting new connections and lets in-flight requests finish,
for up to `MODEL_PROXY_DRAIN_TIMEOUT` (default `10m`). A model call cut anyway fails with a network
error, and Claude Code retries it. One server carries callbacks, heartbeats, GitHub tokens and
model calls, so all of them share the drain:

- a stuck callback connection can hold the process's exit for up to the drain limit too;
- a warm pod's open poll for work is answered at once, with no work, so an idle pod does not hold
  the drain; the pod polls again and reaches the next Worker;
- a new connection during the drain is refused. Claude Code retries a refused model call within
  the budget below, and a heartbeat is sent again on its next tick. A pod's final callback and a
  GitHub-token fetch are not retried;
- the process keeps polling Temporal until the drain ends. It then stops polling and lets an activity
  still running finish for up to 90 s, long enough for a node's 60 s handover to a warm pod and the
  launch or report after it. An activity still running after that is cut. Temporal retries it after
  its timeout, except a node's activity, which is never retried: its node fails until a person
  retries it.

**The stop grace period must cover the drain plus those 90 s.** They run one after the other, and
the 90 s are spent only while an activity is in flight. A Worker stops all its Fleets at once, so the 90 s do not grow
with the number of Fleets it serves. A shorter grace period kills the Worker mid-drain, or cuts a node's handover and
fails that node.

**Claude Code's retry budget.** Claude Code 2.1.280 retries a failed model call 10 times, waiting
min(500 ms · 2ⁿ⁻¹, 32 s) before retry n, plus up to 25% jitter, so it gives up about 160–200 s
after the first failure. A long drain therefore pays off only when another Worker answers new
calls meanwhile: a new-first rollout. A stop-first restart must keep its gap inside that budget.

**Agent API calls cross the Worker too.** Every agent call to the api-server is forwarded by the Worker, so a restart's
gap refuses new agent calls as well. Only `artifact` retries; `list-decisions`, `check-decision`, `report-result`,
`register-pr`, `check-prs`, the roadmap CLIs and `record-base` make one attempt.

**Deploy order.** Roll the api-server first, then the Workers. A new Worker against an old api-server gets a 401 on
every forwarded agent call, and during a multi-replica rollout a new pod's call can reach an old replica that answers
404 for `/internal/`. Do not roll the api-server back past this release while Workers run it. A new api-server with an
old Worker is fine.

### Warm pods across a restart

A warm pod outlives a Worker restart, because the session's state is in the api-server, not the Worker:

- Any Worker process serves a pod's session channel, so a new replica or a restarted Worker carries on where the old
  one stopped.
- The loop retries a session call that gets no answer or a 5xx: up to 6 attempts, waiting 1 s, then doubling up to
  15 s. It keeps polling `/work` through a restart for as long as its idle limit allows.
- If the pod's acknowledgement cannot get through within those retries, the claiming Worker gives the claim up after
  60 s, ends that session, deletes its pod and launches a fresh one.
- A callback handled by a Worker process that did not launch or hand over the node, on another replica or after a
  restart, still records the finish on the session, through the api-server client every Fleet of that process shares.
  Only a failed write leaves the session busy: the pod's release then gets 409, nothing can claim the pod, and it ends
  itself after the idle limit.
- On Docker the session's deadline lives in a file in its staging directory, so a restarted janitor reads it again.

### New-first: a long drain

Two Workers of one Fleet can run at once: each registers under its own instance id, Temporal gives
each task to one of them, and a Worker that did not launch an execution still serves its
callbacks, heartbeats, GitHub tokens and model calls, the way it would after a restart. So roll a
Kubernetes Worker out new-first, and new calls reach the new Worker while the old one drains:

```yaml
spec:
  strategy:
    type: RollingUpdate
    rollingUpdate: { maxSurge: 1, maxUnavailable: 0 }
  template:
    spec:
      terminationGracePeriodSeconds: 720   # MODEL_PROXY_DRAIN_TIMEOUT, the 90 s stop, plus 30 s
      containers:
        - name: worker
          readinessProbe:
            httpGet: { path: /healthz, port: 9090 }   # WORKER_CALLBACK_PORT
```

- The readiness probe keeps the old Worker running until the new one listens on its callback
  port. Without one, Kubernetes counts the new pod ready as soon as its container starts, before
  it has registered.
- A grace period shorter than the drain limit, the 90 s stop and 30 s lets Kubernetes kill the Worker
  mid-drain or mid-handover.

### Stop-first: a drain within the retry budget

A single Docker Worker, or a Kubernetes Worker with the `Recreate` strategy, restarts stop-first:
the old Worker refuses every new connection for its whole drain, and the new one starts only after
it exits. With the `10m` default and a stop grace period raised to fit it, model calls, callbacks
and heartbeats would be refused for minutes, longer than Claude Code retries. Instead, either:

- set `MODEL_PROXY_DRAIN_TIMEOUT=90s`, which leaves the new Worker over a minute to start within the
  budget, with a stop grace period that also covers the 90 s stop: `terminationGracePeriodSeconds: 210`,
  or `stop_grace_period: 3m30s` in compose. Only a stop that finds an activity in flight, such as a
  node's handover, spends any of those 90 s, and only then can the gap outlast the retry budget; or
- leave Docker's default 10 s stop timeout, which cuts the drain at 10 s: in-flight model calls
  are cut and retried, as before the drain existed, and a node's handover in flight is cut, which
  fails that node until a person retries it.

## Executor configuration

`EXECUTOR_TYPE` selects the executor `cmd/worker` builds once at startup; the remaining
variables in each row below configure only that one. An executor never resolves a namespace,
service account, or credential itself — see
[the executor decision](../docs/decisions/2026-09-05---01-worker-owns-tenant-agnostic-executor.md)
— so every one of these is supplied by whoever runs the Worker, not inferred.

**Kubernetes (`EXECUTOR_TYPE=k8s`)** — always runs in-cluster; there is no kubeconfig fallback.

| Variable | Default | Purpose |
|----------|---------|---------|
| `K8S_NAMESPACE` | `choruskube` | The single namespace every agent Job launches into and is torn down within. |
| `K8S_AGENT_SERVICE_ACCOUNT` | `choruskube-agent` | Service account the agent Job's pod runs as. |
| `K8S_AGENT_POD_TEMPLATE_NAME` | `choruskube-agent-pod-template` | ConfigMap holding the operator's agent pod template — see [Kubernetes agent pod template](#kubernetes-agent-pod-template) for which fields apply. |
| `K8S_TEMPLATE_NAMESPACE` | `choruskube` | Namespace the pod template above is read from. |
| `K8S_AGENT_CPU_REQUEST` | `200m` | Default agent-container CPU request; a node execution's own sizing overrides it. |
| `K8S_AGENT_MEMORY_REQUEST` | `2Gi` | Default agent-container memory request; overridable per node. The memory limit is always 1.4× the request, and a capped project may not request more than this default. |
| `K8S_AGENT_CPU_LIMIT` | `1` | Default agent-container CPU limit; overridable per node. |
| `K8S_AGENT_MEMORY_LIMIT` | — | Removed: the limit is derived from the request. The Worker refuses to start while it is set. |

**Credentials on Kubernetes.** A self-hosted Worker on Kubernetes takes its credentials the same
way as on Docker: from a Secret mounted read-only at `CREDENTIALS_DIR`. A Secret's keys are flat,
so the volume's `items` map them onto the folder's nested paths:

```yaml
volumes:
  - name: credentials
    secret:
      secretName: choruskube-worker-credentials
      items:
        - { key: model-credential-anthropic, path: model-credential-anthropic }
        - { key: github-app-id, path: github-app/app-id }
        - { key: github-app-installation-id, path: github-app/installation-id }
        - { key: github-app-private-key, path: github-app/private-key.pem }
# on the Worker container:
volumeMounts:
  - { name: credentials, mountPath: /etc/choruskube/credentials, readOnly: true }
```

Use a `github-pat` item instead of the three `github-app` ones for a PAT. A Secret updated in
place reaches the mounted files without a restart — except under a `subPath` mount, which
never updates — and the Worker reads them on every use. Nothing credential-related is set on
the api-server.

**Docker (`EXECUTOR_TYPE=docker`, the default)** — the local-stack and self-hosted-on-a-single-host path.

| Variable | Default | Purpose |
|----------|---------|---------|
| `DOCKER_HOST` | Docker SDK's own environment-based default | Daemon socket, e.g. `unix:///var/run/docker.sock`. |
| `DOCKER_NETWORK` | `choruskube` | Docker network agent containers and DinD sidecars attach to. |
| `DOCKER_STAGING_DIR` | `/tmp/choruskube-agent-staging` | Base directory for per-execution config/credential staging. In Docker-out-of-Docker deployments this path must be bind-mounted identically on both sides — the Worker's own filesystem and the host daemon it talks to. |
| `DIND_IMAGE` | `docker:29-dind` | The DinD sidecar image, pulled from Docker Hub, used when the node's repo sets none. |

A node that requests Docker gets a DinD sidecar plus a per-execution `ck-workspace-<id>` volume
mounted at `/workspace` in both the agent and the sidecar, so a bind mount the agent sends to the
sidecar's daemon finds the checkout.

**Workload bounds and the janitor.** Every object a launch creates — the agent container, its
DinD sidecar, and both the sidecar's data volume and the shared workspace volume — carries the
same `choruskube/run-id`, `choruskube/exec-id`, `choruskube/tmp-dir`, `choruskube/deadline` and
`choruskube/retention` labels, computed once at launch from the node's own activity timeout,
heartbeat timeout, and `WORKLOAD_RETENTION` (see
[the workload-lifetime decision](../docs/decisions/2026-11-09---02-launching-executor-bounds-workload-lifetime.md)).
Cleanup-by-execution-id always attempts to remove all four — agent container, sidecar, both
volumes, and the staging directory — whether or not the agent container is still there to find.
A janitor goroutine, started by `New` and stopped by `Close`, sweeps the daemon by label on a
one-minute interval: it reclaims a group once its agent container has exited past retention, once
a running (or created but never started) agent container is past its deadline (stopping it first),
or once there is no agent container left and everything else is past its deadline too. It removes a
sidecar as soon as its agent has exited, without waiting on retention. A workload launched before
these labels existed carries no deadline, and the janitor leaves it alone: remove such leftovers by
hand once, with no run in flight. A warm pod's group is keyed by its session id instead of an execution id, and its
deadline moves with every node it takes: the Worker rewrites a `deadline` file in the group's staging directory, which
the janitor reads in preference to the label. Reading labels straight off the daemon, rather
than any in-memory state, is what lets the janitor pick back up correctly after a Worker restart,
and what keeps it from ever touching a workload whose staging directory lies outside its own
`DOCKER_STAGING_DIR`.

### Kubernetes agent pod template

The Kubernetes executor builds each agent pod itself and takes only named fields from the
operator's `PodTemplate` (stored under the wrapper ConfigMap's `template.yaml` key); everything
else in the template is ignored.

| Template fields | Applied to |
|-----------------|------------|
| `nodeSelector`, `affinity`, `tolerations`, `topologySpreadConstraints`, `priorityClassName` | Every agent pod. |
| `runtimeClassName`, `hostUsers`, the `dind` init container, the `agent` container's `env` and `volumeMounts`, the pod's `volumes` | Only pods for nodes that request Docker. |

Scheduling fields reach every pod because they decide which nodes may run an agent at all; the
Docker parts stay on Docker nodes because no other agent needs the sidecar or its runtime. A field
the template sets replaces the executor's own value outright rather than merging with it, so the
pod gets exactly what the template says. The one exception is the `dind` container's memory
limit: the executor sets it to 1.4× the container's memory request, so the template declares only the
request, and a template that declares the limit is rejected as malformed. The executor also mounts
the agent's workspace volume into the `dind` container at `/workspace`, read-write, so a bind mount
the agent sends to the sidecar's daemon finds the checkout instead of an empty directory; a template
that already mounts something at `/workspace` keeps its own mount. The Worker refuses to start
when the template is missing or malformed, and reads it once per process — restart the Worker after
editing it.

**Pod Security contract.** A namespace enforcing the Kubernetes Pod Security `baseline` level
admits every pod shape this executor builds. The agent container runs as root, which `baseline`
allows, and adds only capabilities in `baseline`'s allowed set. With Docker, that holds only as long as the
template-supplied parts also meet `baseline`: the `dind` sidecar must not be privileged, must add
no capability outside `baseline`'s allowed set, must bind no host port, and must set no unconfined
seccomp or AppArmor profile; no template volume may be a host path. `executor/k8s/podsecurity_test.go`
runs every pod shape `Execute` builds through the upstream `k8s.io/pod-security-admission` evaluator
to prove this. A pod the namespace refuses leaves its Job with a `FailedCreate` event, and the Job
never runs. A namespace that also sets Pod Security's `warn` level returns the violation as a
warning on the Job create, which the Worker logs: its Kubernetes client (`cmd/worker/main.go`)
keeps client-go's default warning handler, which logs every API warning.

## Build and test

```sh
go build ./...
go test -race ./...
```

See [CONTRIBUTING.md](../CONTRIBUTING.md) for the full test strategy and
[ARCHITECTURE.md](../ARCHITECTURE.md) for how the components fit together.
