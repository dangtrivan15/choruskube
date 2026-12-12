# An agent pod outlives its node

**Status:** current; its Fleets stopping in turn (the drain plus N × 90 s), its list of what the launch spec
covers, and its consequence that a callback on a process that did not launch or hand over the node does not record
the finish are superseded by
[2026-12-11---02](2026-12-11---02-warm-pod-stop-finish-launch-spec-and-finished-secrets.md); its accepted risks that a
node can read the session token from `/proc/1/environ`, tamper with the loop's state, trace the loop under Yama
`ptrace_scope` 0 and plant the Docker client config the loop reads, its `/tmp` rule keyed on the loop's uid, and its
ending of a pod whose clone holds another uid's directory are superseded by
[2026-12-11---03](2026-12-11---03-a-node-runs-as-the-agent-user-under-a-root-session-loop.md) for a pod whose loop
starts as root; its best-effort volume prune, and the accepted risk that unpruned DinD volumes reach the next node,
are superseded by the same entry for every pod: a failed volume prune ends the pod; its failure and no-reuse
conditions are extended by [2026-12-12---01](2026-12-12---01-warm-pod-clean-up-refusals-exit-status-and-one-node-pods.md);
its Secrets section's first-node secret and its api-server hash recovery, and "Old images degrade", are superseded,
from the release in which the Worker stops minting, by
[2026-12-12---03](2026-12-12---03-a-nodes-secret-is-minted-in-its-pod-and-checked-against-its-session.md)

## Context

Every node started a new pod. The Worker prepared it, the cluster scheduled it and pulled the image, and the driver
cloned every repo, downloaded the inputs and logged into GitHub before the agent started. The pod was thrown away when
the node ended, so every node of a run paid the whole start-up again, and for a short node the start-up was most of its
time. Work that waits on a person also needs a pod that can wait and then carry on in seconds.

## Decision

**A warm pod serves its run's next node.** Consecutive nodes of one run that need the same kind of pod run in it, one
at a time. This is on by default, with no flag. A pod belongs to one run, because its workspace holds that run's repos
and branches, and it never serves another run.

### The registry

The api-server keeps one row per warm pod, called a session, in `agent_session`. The row holds:

- the run, the launch spec and the pod's name;
- the state and the node execution it is bound to;
- the work handed to it, and whether the pod acknowledged it;
- the session token's hash, and the hash of the secret the pod minted for its current node;
- `last_seen_at`, `idle_since` and the deadline.

The states are `busy`, `cleaning`, `idle` and `ended`. A fifth, `starting`, is reserved and unused. Every move is one
`UPDATE` guarded by the expected state. Worker replicas, the pod's own exit and a claim can race on one row, and
exactly one of them wins.

| Move | From → to | Made by |
|---|---|---|
| launch | (new row) → `busy`, already acknowledged | the Worker launching the pod for its first node |
| finish | `busy` → `cleaning` when the node completed with a non-empty result, else → `ended` | the Worker that receives the node's callback |
| claim | `cleaning` or `idle` → `busy`, unacknowledged, carrying the work | the next node's Worker |
| acknowledge | unacknowledged `busy` → acknowledged, with the node secret's hash | the pod |
| release | `cleaning` → `idle` | the pod, after clean-up |
| end | anything but an unacknowledged `busy` → `ended` | the pod: idle too long, after a node that failed, or unable to clean up |
| abandon | unacknowledged `busy`, bound to this node → `ended` | the claiming Worker, when the handover timed out |
| end for an execution | → `ended` | the Worker deleting a node's workload, or whose launch of it failed |

The registry is the only record of a session, so any Worker replica serves any pod's session channel, and a Worker
restart loses no session state.

### Claim, else launch

A node activity prepares as before, then:

1. **Claim.** It asks the registry for a pod of its run that:
   - has the same launch spec: a hash of the image, Docker-in-Docker and its image, the memory requests, the memory
     ceiling exemption, the namespace, the service account and the runtime, none of which can change after launch;
   - has said hello, meaning its session loop runs;
   - is `cleaning` or `idle`;
   - is alive: its node called back, or the pod reached its Worker, within the last 60 s.

   It prefers an `idle` pod. The claim writes the node's `config.json` and env into the row. The env never carries
   `JOB_SECRET`, and the api-server refuses work that does (400).
2. **Hand over.** The activity waits up to 60 s for the pod's acknowledgement. It then moves the pod's deadline and
   reports the pod's name and the node secret's hash in `workload/complete`, as a launch does. Without an
   acknowledgement it abandons the claim, deletes that pod and launches. A pause or cancel is a workflow signal that
   ends the claimed session through `DeleteAgentJob`, and the workflow never cancels the activity. The wait stops
   because each poll reads the registry and sees the session ended. Its heartbeat only keeps the activity alive and
   delivers a Temporal-level cancel or the workflow's end. A session found ended while still bound to the node and unacknowledged was ended by `DeleteAgentJob`
   for this node, because the pod's own end refuses such a session and a claim cannot rebind a busy one. The node
   was paused or cancelled, so the activity fails at once, without retry, and launches nothing.
3. **Launch** when nothing could be claimed: a new pod whose first node is this one.
4. **Return pending.** Completion is unchanged: the pod's callback completes the activity by ID through any replica.

Claiming a pod that is still `cleaning` is what gives sequential nodes reuse. The next node exists only seconds after
the previous one called back, while its pod is still cleaning up.

The orchestrator does not change. Only the Worker knows pods exist. `DeleteAgentJob` and `FetchPodLogs` resolve a
node to its session through the registry. On pause, failure, timeout or cancel, `DeleteAgentJob` ends the session and
deletes the whole pod, but only while the session is still bound to that node: a claim may already have bound it to a
later one.

**Sessions run only on an executor that can manage them.** The Worker uses sessions only when its executor implements
`executor.SessionExecutor`, which extends a pod's deadline, deletes the pod and reads its logs. A wrapping executor
that does not forward that interface keeps one pod per node. Its session pods would never have their deadline
extended, so the executor would kill them mid-node.

**A stopping Worker waits out a handover.** AI activities are never retried, so a node whose handover a Worker stop
cut would fail until a person retries it. After the callback server's drain, the Worker therefore lets an activity in
flight finish for up to 90 s: the 60 s handover, plus 30 s for the launch or report after it. A deployment's stop
grace period must cover the drain plus those 90 s for one Fleet. A Worker stops its Fleets in turn, so one serving N Fleets can
need the drain plus N × 90 s. That requirement supersedes the grace period of the drain limit plus 30 s,
and the cut at the drain's end, in
[2026-12-04---01-the-agent-never-holds-the-claude-token-the-worker-adds-it](2026-12-04---01-the-agent-never-holds-the-claude-token-the-worker-adds-it.md).

### Inside the pod

`agent-images/agent-base/session-loop` is the image's entrypoint. Given a session id and token, it:

- runs the first node from the mounted `config.json`, as a pod always did, so the first node starts as fast as before;
- runs the driver, `entrypoint.sh`, as a child process per node, in a process group of its own, so the driver's
  assumption of a fresh process (its env, traps and heartbeat loop) still holds. The driver reads the node's
  configuration from `CHORUSKUBE_CONFIG`, a writable copy, because `/workspace/config.json` stays the first node's
  mount. Wherever the node's prompt or the system prompt names the mount, the driver names the copy instead, so
  an agent told to read its iteration, repos or branch from the mount reads its own node's;
- cleans up after each node, then releases the pod;
- long-polls its Worker for the next node. On one, it writes that node's configuration, mints the node's secret,
  acknowledges the work and runs it;
- exits when its run is finished or its session is over (410), or when the Worker refuses its token (401), because the
  token never rotates;
- exits without running its first node when its hello finds the session already ended (409): the node was paused or
  cancelled before the pod started;
- after 5 minutes idle, ends its session and exits. If a claim wins the race to that end, the pod takes the work
  instead.

Without a session in its env it execs the driver, exactly as before.

The driver's clone step becomes a reset when the clone is already there (see the hygiene section). The reset happens at
the start of the next node, not before release. Release stays fast, so a node that claims a pod during its clean-up is
not left waiting out its 60 s handover on a `git fetch`.

The pod reaches its Worker for all of this on the session channel, `/api/v1/session/hello|work|ack|release|end` on the
Worker's callback port, with its session token. The Worker relays each step to the registry. It holds a poll for up to
30 s and re-reads the row about once a second, so the api-server holds no long-lived request.

### Secrets

- **The session token** is 32 random bytes the Worker mints at launch. The api-server stores only its hash. It
  authenticates only the session channel, and it lives as long as the pod. The loop keeps it to itself: neither the
  driver nor the node inherits it in its env.
- **The first node's `JOB_SECRET`** is minted by the Worker and launched with the pod, as before.
- **A pulled node's `JOB_SECRET`** is minted by the pod.
  - The loop takes 32 random bytes when it picks up the work and gives the secret only to that node's driver.
  - Only its sha256 travels back, in the acknowledgement.
  - The claiming Worker reports that hash in `workload/complete`, and the Worker's routes verify the node's secret
    against it as they verify any other.
  - A Worker process that did not see the handover, such as another replica or one that restarted, reads the hash from
    the api-server, and only while the node is `pending` or `running`. Until `workload/complete` records it on the
    node, it reads the hash from the session the node acknowledged, while that session is still busy with the node,
    so a claiming Worker that crashed in between does not leave the node unable to authenticate.

  Neither the registry nor the Worker ever holds a node secret in a readable form.

### Lifetime

- **Idle 5 minutes.** A pod with nothing to do for 5 minutes ends itself. The limit is the low end of the 5–10 minutes
  considered. An idle pod keeps its full memory request, and a pod idles before every human gate and after every
  parallel join. Memory is the cluster's tight resource, and a pod stuck Pending surfaces as a heartbeat timeout.
  It is one Worker setting, `SESSION_IDLE_LIMIT`, which the Worker adds to the deadline and launches each pod with,
  so the two always agree.
- **The deadline follows the work.** At launch and at every handover the Worker moves the pod's deadline to now + the
  node's timeout + `executor.LogGrace` + the idle limit.
  - On Kubernetes it patches the Job's `activeDeadlineSeconds`.
  - On Docker it rewrites a `deadline` file in the session's staging directory. The janitor reads that file in
    preference to the label, because a label cannot change after the container is created.

  The deadline therefore ends only a pod whose node has already overrun its own timeout, which Temporal and
  `DeleteAgentJob` handle anyway, or a pod whose loop hung. For a warm pod this supersedes the deadline stamped once
  at launch, and read by the Docker janitor only from the label, in
  [2026-11-09---02-launching-executor-bounds-workload-lifetime](2026-11-09---02-launching-executor-bounds-workload-lifetime.md).
- **No sweeper.** Pods end themselves: when idle, when their run is finished, or at their deadline. A row whose pod died
  is never claimed, because the pod is no longer alive.
- **Failure ends the pod.** The session ends instead of being released when:
  - the node's driver exits non-zero (the loop then reports the node failed, in case it never called back);
  - the callback reports a failure, an empty result or a quota park. A park lasts hours, and the resumed node restores
    its transcript on a new pod anyway;
  - clean-up fails;
  - `DeleteAgentJob` deletes the node's workload.

### Old images degrade

A session can be claimed only after its loop has said hello. A project image built before the loop keeps its old
entrypoint until it is rebuilt. It runs the mounted first node and exits, never says hello and is never claimed, so it
behaves as a one-node pod, as before. Two other pods serve their first node and then end: one whose runtime's `describe`
lacks `reset`, and one whose `$HOME` cannot be snapshotted.

A Worker from before this change launches no session, and the loop then execs the driver, so a new image runs under an
old Worker unchanged.

### The runtime's `reset` verb

This extends the subcommand table of
[2026-12-08---01-core-talks-to-an-agent-runtime-through-an-executable-contract](2026-12-08---01-core-talks-to-an-agent-runtime-through-an-executable-contract.md):

| Subcommand | When it is called | stdout | Exit code |
|---|---|---|---|
| `reset [CLONE…]` | By the session loop, not the driver, after each node of a warm pod, once that node's processes are gone. Each `CLONE` is the absolute path of a clone the node used. | Logs only. | 0 = clean. Non-zero: the pod ends instead of serving another node. A relative `CLONE` exits 64. |

`agent-runtime-<rt> reset [abs-clone-path…]` wipes what the agent remembered. It also deletes the runtime's
clone-local agent config in the given clones, because a runtime may load that config from anywhere in a working tree,
git-ignored or not. Tracked copies come back with the next node's checkout. `reset` is a runtime capability
(`RuntimeCapability.RESET`, `reset` in `describe` and in the runtime catalog). A runtime that does not declare it gets
no reuse.

- **Claude Code** removes:
  - everything it keys by session under `~/.claude`: `projects`, `todos`, `plans`, `file-history`, `shell-snapshots`,
    `session-env` and `history.jsonl`;
  - the repo-session state and the adapter's own state;
  - every `.claude/`, `CLAUDE.md`, `CLAUDE.local.md` and `.mcp.json` under each clone, outside `.git`, never following
    a link.
- **The mock runtime** removes its state directory.

### Cross-node hygiene inside one run

A warm pod runs one run's nodes at one trust level, with cheap hygiene between them, and keeps the download caches.
The next node must not see the previous node's processes, containers, inputs or outputs, untracked or uncommitted repo
changes, git state, agent memory or configuration changes.

After each node the loop:

- kills every process the node left and removes every DinD container, failing clean-up when it cannot. It then
  prunes DinD volumes and networks, best effort: a failure there does not fail clean-up, and a daemon older than
  Docker 23 keeps named volumes;
- calls the runtime's `reset`;
- removes everything under `/workspace` but the clones and the mounts, and recreates an empty `in/` and `out/`;
- removes the `/tmp` entries the loop's uid owns, apart from its own state. An entry owned by another uid came with the
  image, because a node never runs as root;
- restores `$HOME` from a snapshot it took at pod start, before any node ran:
  - The snapshot excludes the kept caches: `~/.gradle/{caches,wrapper}`, `~/.m2/repository`, `~/.npm`, `~/.cache`,
    `~/go/pkg/mod` and `~/.cargo/registry`.
  - Its digest is held only in the loop's memory and verified before every restore. A node runs as the same uid and
    could rewrite the snapshot on disk. It cannot change the loop's memory as long as the host's Yama `ptrace_scope`
    is 1 or more, which stops a process tracing its parent.
  - If the snapshot fails or would exceed 1 GiB, the pod serves one node and then ends.
  - The git identity and the `gh` login are therefore not kept between nodes: each node's driver sets them up again.
- replaces each clone's `.git` with an empty one, so no git state a node wrote outlives the node and no git command
  reads it;
- ends the pod at release when a clone holds a directory owned by another uid, because the next node's reset could not
  remove what is in it.

The next node's driver then resets each clone it finds:

- it builds a fresh `.git` from the trusted URL in the node's configuration, with a depth-1 fetch, and never reuses the
  earlier node's `.git`;
- before the checkout, it deletes every nested `.git`, `.gitignore` and `.gitattributes` in the working tree. The
  checkout restores the tracked ones;
- after the checkout and `reset --hard`, it empties every gitlink (submodule) directory and runs `clean -ffd`, never
  `-x`, so git-ignored build outputs and `node_modules` stay;
- a guard then requires `ls-files --others` to print nothing.

If any step fails, the driver removes the clone and clones afresh.

The loop's own git and curl calls run sanitized, with no global or system git config and `curl -q`, on a fixed
root-owned `PATH`. A node therefore cannot plant a git or curl config, or a binary on the loop's `PATH`, that the
loop's git or curl then runs.

**Clean-up fails closed, apart from the volume and network pruning.** When the node failed, or any other clean-up
step fails, the pod is never offered to the next node. AI activities are not retried, and a failed node parks the run
until a person clicks Retry, so a dirty pod would cost the run, not just one node.

**Accepted risks.** This is not isolation between nodes. That would need a separate agent uid. Within one run:

- A later node can read the session token from `/proc/1/environ`, since the loop runs as the same uid. With it, the
  node could end its own pod, or acknowledge the run's next work while the pod is cleaning up.
- An image built before the loop runs its old driver as the pod's first process. Under a Worker that launches
  sessions, that driver does not strip the session token from its env, so the agent inherits it. With it, the agent
  could say hello for its pod, end it, or acknowledge the run's next work, until the image is rebuilt.
- A node can tamper with the loop's state files.
- On a host whose Yama `ptrace_scope` is 0, a node can trace the loop and change its memory, the snapshot's digest
  included.
- The loop's `docker` calls run before `$HOME` is restored, so they read a `~/.docker/config.json` the node wrote.
- DinD volumes and networks a prune failed to remove, and named volumes on a daemon older than Docker 23, reach the
  next node.
- A node can poison a kept cache. Within one run, later nodes already execute what earlier nodes committed, the
  branch's build files and tests included, so this gives a node no reach it lacked.

## Consequences

- A reused pod skips scheduling, the image pull and the DinD start, and keeps its download caches and each clone's
  git-ignored build outputs. It still fetches each repo at depth 1 for every node.
- An idle pod holds its full memory request for up to 5 minutes after each node.
- A pod's log holds every node it served. Before each pulled node, the loop prints `session-loop: running node <id>`.
  The failure tail shows the pod's last lines, which belong to the failing node.
- A session pod's resources are named for the session. On Kubernetes the Job is `agent-s-<first 8 hex of the session
  id>`. On Docker the container name carries those 8 hex and the `choruskube/exec-id` label the whole session id. The
  `choruskube/run-id` label still names the run, for operators to read.
- A callback handled by a Worker process that did not launch or hand over the node, such as another replica or one
  that restarted, does not record the finish on the session. The pod's release then loses, nothing can claim the pod,
  and it ends after the idle limit. The run's next node gets a new pod. This is safe, but that pod is not reused.
- No reuse for:
  - a node that leaves a directory owned by another uid in a clone, for example through a DinD bind mount: its pod
    ends at release;
  - an image whose `$HOME` holds more than 1 GiB outside the caches;
  - a runtime without `reset`.

## Rejected alternatives

- **Opt-in per template.** Reuse is on by default and has no flags, to avoid building machinery for an experiment.
  Opting out can come later.
- **Session state only in Worker memory.** It is lost on a restart and invisible to a second replica.
- **The work carrying the node's secret, cleared on acknowledgement.** It still leaves a readable node credential at
  rest for the handover window. The pod minting the secret leaves none.
- **The Worker pushing work into the pod.** It needs ingress to agent pods, while today they only call out.
- **A sweeper that ends idle pods.** Pods end themselves, so durability stays with Temporal and the pods, with no sweep.
- **The orchestrator managing sessions.** It would have to learn about pods. Claiming inside the node activity, else
  launching, keeps it unchanged.
- **Wiping repos fully between nodes (`clean -fdx`).** It deletes the caches that make reuse pay.
- **A fixed lifetime cap (12 h).** At the cap it could cut valid work, and it retires warm pods for no reason. The
  deadline follows the work instead.
- **The callback's response carrying the next node.** When the callback is sent, the next node does not exist yet,
  because the callback is what makes the orchestrator create it. A pod that can be claimed while it cleans up, plus a
  poll answered as soon as it is claimed, gives the same immediacy.
- **Claiming only `idle` pods.** The next node arrives while the previous pod is still cleaning up, so sequential nodes
  would always launch new pods.
- **Resetting repos before release.** A node that claims the pod during clean-up would spend its 60 s handover waiting
  on a `git fetch`.
- **A fresh `$HOME` and a fresh clone per node.** It loses the caches that make reuse worthwhile.
- **An allowlist of config paths in `$HOME` to restore.** Config lives all over `$HOME`, so an allowlist would miss a
  path. A full restore from the snapshot leaves nothing out.
- **Regenerating `.git/config` and clearing hooks while keeping `.git`.** Enumerating `.git`'s attack surface never
  ends: index flags, replace refs, alternates, tampered objects. A fresh `.git` from the trusted URL costs one depth-1
  fetch.
