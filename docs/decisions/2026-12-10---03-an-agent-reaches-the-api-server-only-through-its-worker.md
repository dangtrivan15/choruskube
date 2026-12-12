# An agent reaches the api-server only through its Worker

**Status:** current; its Worker verifying the bearer with the callback routes' verifier is superseded, from the release in which the Worker stops minting, by [2026-12-12---03](2026-12-12---03-a-nodes-secret-is-minted-in-its-pod-and-checked-against-its-session.md)

## Context

An agent pod called the api-server directly, presenting its own per-execution secret (`JOB_SECRET`). That made the
api-server reachable from every pod, so every deployment needed a network rule letting agents reach it. It also tied
the pod's identity to a secret the api-server validates against a hash it stores. The Worker already launches the pod
and already serves it a callback port for results, heartbeats, GitHub tokens and model calls. The pod therefore had
two doors, and only one of them was the Worker's.

## Decision

**The Worker is the agent's only door to the api-server.**

- **The Worker serves the agent API.** On its callback port it serves `/internal/` and forwards the call to the
  api-server. It accepts only the canonical agent-tier shape,
  `/internal/runs/{run}/node-executions/{exec}/{route}`. A path that is not in canonical form (dot segments, `;`,
  `//`) is a 404, and a path whose escapes change the decoded path (`%2F`, `%2e`) is a 400, so the path it checks is
  the path the api-server routes. An escape that decodes to an ordinary character, such as `%20`, is judged by the
  same strict rules as the decoded path.
- **The Worker checks the caller, then speaks for it.** It verifies the bearer as that node's own `JOB_SECRET`, with
  the verifier the callback routes already use, then replaces `Authorization` with the Worker's current credential.
  The agent's secret never reaches the api-server on this path.
- **The api-server has a Worker branch in the agent tier of `InternalAuthFilter`.** It accepts a Worker credential on
  `/internal/runs/{run}/node-executions/{exec}/**` only when `WorkerAuthorizer` admits that credential for the path's
  run and the execution belongs to that run and is `pending` or `running`. Admission to a run outlives the run, so
  the liveness check is what bounds a Worker to live work. A refusal reads the same as an unknown credential.
- **`config.json` points at the Worker.** An agent's `api_server_url` is the Worker's pod-facing root, derived from
  `CALLBACK_URL`. The agent CLIs already read that URL and send `JOB_SECRET`, so none of them changed.
- **The `JOB_SECRET` branch is unchanged.** A pod launched before the deploy still calls the api-server directly with
  its secret and keeps working until it finishes.
- **The e2e DinD connectivity scenario probes the Worker's `/healthz`** instead of the api-server, because the
  Worker is the control-plane address a pod must reach.

## Consequences

- A network rule that lets agents reach the api-server is no longer needed and can be dropped, once no pod launched
  before this change is still running. Removing it is a configuration change that merges after the code, never with
  it.
- A per-node secret now only authenticates the pod to its Worker. The api-server no longer needs to see it on this
  path.
- A Worker on any Fleet can act on its own runs' live nodes through the same seam it already uses for `/worker/**`.
- A finished node's routes are closed to a Worker. An agent secret still works on a finished node's path, as before,
  on the unchanged direct branch.
- Every agent call now costs one extra hop and one more place that can be down: the Worker. A Worker restart drains
  in-flight calls, but a new connection during the restart's gap is refused. Only `artifact` retries (5xx and
  connection errors, 5 attempts). `list-decisions`, `check-decision`, `report-result`, `register-pr`, `check-prs`, the
  roadmap CLIs and `record-base` make one attempt, and a `record-base` failure is swallowed.
- Deploy the api-server first, then the Workers. A new Worker against an old api-server gets a 401 on every
  forwarded call, so nodes fail at their first agent call (for example `list-decisions`). During a multi-replica
  Worker rollout a new pod's call can land on an old replica, which answers 404 for `/internal/`. Do not roll the
  api-server back past this release while Workers run it. A new api-server with an old Worker is fine, because the
  direct `JOB_SECRET` branch is unchanged.
- A later step could move the per-node secret off the pod entirely, for example by binding a pod to a reusable
  session. That is not decided here.

## Rejected alternatives

- **Keeping per-node secrets as readable copies on the api-server so any replica can verify them.** Node credentials
  are the platform's own; no readable copy should sit at rest.
- **Per-node rotating credentials minted per Worker.** The Worker's own credential plus the pod's binding to its
  node gives the same reach with nothing issued per node.
- **Signed short-lived tokens (JWT).** The api-server would take on signing-key management, and a single token cannot
  be revoked early.
- **Relaying the agent's `JOB_SECRET` unchanged through the Worker.** The api-server would still authenticate pods
  directly by per-node secret, so that secret would stay the api-server's credential and nothing would move toward
  the Worker as the trust boundary.
- **Letting the Worker push work into the pod.** It needs ingress to agent pods, while today they only call out.
