# A node's secret is minted in its pod and checked against its session

**Status:** current

## Context

A node authenticates with its own `JOB_SECRET`. For a pod's first node the Worker minted it and launched the pod
with it, so the Worker held a readable copy: in a Kubernetes Secret or a container's environment, and in the
executor's resolver that hands the hash back to a Worker process that never saw the launch. Only a later node's
secret was minted by the pod
([2026-12-11---01-an-agent-pod-outlives-its-node.md](2026-12-11---01-an-agent-pod-outlives-its-node.md)).

A session binds a pod to one node, so the registry knows which node a pod serves. In the release in which the Worker
stops minting, every launch is a session. The goal: nothing outside the pod mints a node secret or keeps a readable
copy of one.

The session token cannot be that credential. It authenticates the loop, which runs as root, not a node. A node that
held it could end its own node early, acknowledge the next node's work and post that node's result
([2026-12-11---03-a-node-runs-as-the-agent-user-under-a-root-session-loop.md](2026-12-11---03-a-node-runs-as-the-agent-user-under-a-root-session-loop.md)).
So each node needs a credential that names only itself. The question was who issues it and where it is checked.

## Decision

**The loop mints every node's `JOB_SECRET`.** It takes 32 random bytes, gives the secret only to that node's driver
and acknowledges the node with its sha256. This is what it already did for a pulled node. It now does the same for
the first node when the pod was launched with no secret.

**From the release in which the Worker stops minting, the session row is the only record of it.** The registry stores
the hash on the session bound to the node, from that acknowledgement, and never the secret. A hash recorded on the
execution row is still accepted until the release that drops that column. A first node arrives acknowledged with no hash; the loop's `/ack` records
the hash once.

**The Worker verifies through the registry.** A route that takes a node's secret asks the api-server
(`POST /worker/runs/{runId}/node-executions/{nodeExecId}/agent-session/verify`) whether the hash belongs to the
live session bound to that node. It answers 204, or 404 for every refusal of the hash, so it never says which part failed. The
Worker keeps the guarantees of
[2026-12-11---02-warm-pod-stop-finish-launch-spec-and-finished-secrets.md](2026-12-11---02-warm-pod-stop-finish-launch-spec-and-finished-secrets.md):

- a finished node's secret is refused at once on the process that finished it;
- on any other process, within a minute of the api-server recording the finish;
- while the api-server cannot answer, a hash a process already verified keeps working, so an outage does not fail
  live nodes.

**From the release in which the Worker stops minting, it mints, mounts and stores none.** Its executors launch a pod
with no node secret, and the executor's resolver of a node's hash goes. Every launch is a session, so the registry is
the only place a hash is recovered from.

**Why the loop mints it.** Measured against the threats below, a loop-minted per-node secret is blocked on T1, dead
at `busy -> cleaning` for T2, a dead secret for T3, bounded to its own live node for T4, hashed only for T5 and
reuses `/ack` for T6.

The threats: forging the next node's result (T1), using a credential after its node finished (T2), a privileged
container outliving clean-up in the pod's network namespace (T3), an exfiltrated credential (T4), a readable copy at
rest (T5), and new surface (T6).

### What the loop does with the first node

- With no `JOB_SECRET` in the pod, it mints one and acknowledges it before running the node. It logs
  `session-loop: acknowledged node <id>`.
- An acknowledgement answered 409 (the session ended before the pod started, as a stop ends it) or 410 (the session
  is over) exits 0 without running the node. A minted secret authenticates only after its acknowledgement, so a node
  that could not be acknowledged must not run.
- A pod launched with a secret keeps running its node on that secret when the acknowledgement fails. This is what lets
  a Worker from before this change launch a pod under a new image.

### Rollout

This is staged with no guard in code. The first and third steps ship in different releases.

1. **The api-server and the loop learn the new way.** The api-server records a first node's hash on `/ack` and serves
   the verify route; the loop acknowledges and mints the first node's secret; the e2e agent-route probes go through
   the node's own Worker. The Worker still mints, so nothing changes for a running pod and an image from before this
   step works as it did.
2. **Every project image is rebuilt `FROM` the published agent image.** This is the owner's gate. It needs a week of
   sessions without a defect that sessions cause, every image of every project with a run in the last 30 days rebuilt,
   and proof from traffic, after a day of normal runs, for each active project: its pods log
   `session-loop: acknowledged node <id>`, or its image was built after the first step's agent-image publish.
3. **The release in which the Worker stops minting.** It launches no secret, verifies through the registry and makes
   sessions the only launch path. A pod in flight at its deploy whose acknowledgement failed still has the secret its
   Worker minted, and the verifier keeps accepting a hash recorded on the execution for those pods.
4. **The api-server stops recording hashes on the execution.** It waits until no node relying on an execution-row
   hash is still live, and at least a day after the third step. The dead routes, request fields and orchestrator code
   that carried a node secret go with it.

An image not rebuilt before the third step fails outright, not quietly: its old entrypoint finds no `JOB_SECRET`, and
the driver stops with "JOB_SECRET environment variable not set", so the node fails at its heartbeat timeout. It cannot
run unauthenticated. Rebuilding is the repair.

**For a self-hoster**, the first and third steps ship in different releases, and the third's release notes say:
rebuild every image built `FROM` the published agent images before upgrading.

## Consequences

- From the release in which the Worker stops minting, no process outside a pod holds a node secret. A copy a pod's operator can read, in a Secret or a container's
  `env`, is gone for the first node as it was for a later one.
- From that release, a node's secret works only while its session is bound to that node. A DinD container that outlives clean-up and
  shares the pod's network namespace holds a secret that is dead once the session moves on.
- A node whose acknowledgement is refused does not run. A stopped first node, which a pod launched with a
  Worker-minted secret could run until its deadline, now ends with its pod once the Worker mints none.
- Every route that takes a node secret costs the api-server one more lookup on a process that has not cached the
  hash. The minute's re-check is unchanged.
- The session-loop log reads `acknowledged node <id>` for the first node too.

## Supersedes

- [2026-12-10---03-an-agent-reaches-the-api-server-only-through-its-worker.md](2026-12-10---03-an-agent-reaches-the-api-server-only-through-its-worker.md):
  its Worker verifying the bearer with the callback routes' verifier. The Worker verifies with the registry check
  instead. Its api-server `JOB_SECRET` branch is not touched here.
- [2026-12-11---01-an-agent-pod-outlives-its-node.md](2026-12-11---01-an-agent-pod-outlives-its-node.md): the first
  node's secret minted by the Worker, a Worker process recovering a hash from the api-server or the executor, and
  "Old images degrade": a pod from an image before the loop's first-node acknowledgement now fails instead of
  behaving as a one-node pod.
- [2026-12-11---02-warm-pod-stop-finish-launch-spec-and-finished-secrets.md](2026-12-11---02-warm-pod-stop-finish-launch-spec-and-finished-secrets.md):
  the minute's re-check path through the executor and the api-server's recorded hashes is replaced by the
  registry check, which keeps the pending-or-running gate. Its guarantees stand.
- [2026-12-12---01-warm-pod-clean-up-refusals-exit-status-and-one-node-pods.md](2026-12-12---01-warm-pod-clean-up-refusals-exit-status-and-one-node-pods.md):
  its accepted window, where a one-node pod runs a stopped first node and the Worker may accept its secret because the
  launch cached it. A first node's acknowledgement answered 409 now ends the pod without running it.
- [2026-11-13---03-live-cross-run-proof-reads-containers-and-the-api-description.md](2026-11-13---03-live-cross-run-proof-reads-containers-and-the-api-description.md):
  its probes through a plain `fetch` to the api-server. The probes are sent from inside the node's container to the
  node's own Worker.

Each supersession takes effect in the release in which the Worker stops minting, except the probes', which holds now.

## Rejected alternatives

Each is measured against the threats named in the Decision.

- **The node holds the session token.** It forges the next node's result and everything a root loop may do, and a
  stolen token serves every later node of the pod.
- **One token for all of a pod's nodes.** A leftover DinD container shares the pod's network namespace, so it can post
  the next node's result with a token that stays live for the whole pod. It needs a second token and its checks.
- **A root broker in the pod.** A leftover DinD container calls it as the next node. It adds a root network service per
  pod, and Claude Code cannot talk to a unix socket.
- **Identifying the pod by its network identity.** A leftover container shares the namespace, and the Docker executor
  and per-namespace Fleets make a mapping from address to session fragile.
- **Keeping the Worker minting the first node's secret.** It keeps a readable copy in a Secret or a container's
  environment, and keeps both executor resolvers.
- **Collapsing the last two steps.** A pod in flight at the deploy of the step before would lose its hash recovery
  before anyone had shown none is live.
