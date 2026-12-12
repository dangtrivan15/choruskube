# A warm pod refuses a default docker socket and an unreachable clone parent, exits as its failed node, and serves one node without hello

**Status:** current; its start-time refusals are extended by [2026-12-12---02](2026-12-12---02-unreadable-dind-ends-a-warm-pod-at-start.md); its accepted window, "the Worker may accept its secret: the launch caches it", is closed from the release in which the Worker stops minting by [2026-12-12---03](2026-12-12---03-a-nodes-secret-is-minted-in-its-pod-and-checked-against-its-session.md), because a one-node pod's first-node acknowledgement, answered 409, ends the pod without running the node

## Context

[2026-12-11---01](2026-12-11---01-an-agent-pod-outlives-its-node.md) lets an agent pod serve its run's later nodes,
and lists when clean-up fails and the pod ends instead.
[2026-12-11---03](2026-12-11---03-a-node-runs-as-the-agent-user-under-a-root-session-loop.md) runs each node as uid
1000 under a root session loop and adds the clean-up rules that root makes possible. A review of the session loop
found two ways past those rules, a pod whose exit hid its node's failure, and a choice those entries leave unstated:
why a pod that serves only one node never says hello. This entry adds all four. It supersedes nothing.

## Decision

### A docker socket at the default path ends the pod

**Threat.** A node can reach a docker daemon without `DOCKER_HOST`: the docker CLI's default is
`/var/run/docker.sock`, and `docker -H unix:///var/run/docker.sock` names it whatever the pod sets. Clean-up empties
only the daemon `DOCKER_HOST` names, and only when it is set. Containers a node started on the default socket's
daemon could keep running, and writing into the workspace, after clean-up, for the run's next node to find.
[2026-12-11---03](2026-12-11---03-a-node-runs-as-the-agent-user-under-a-root-session-loop.md) already fails clean-up
for a `DOCKER_HOST` that is not tcp; a socket that `DOCKER_HOST` does not name escaped that rule.

**Mitigation.** Anything at `/var/run/docker.sock` means the pod is never offered to another node, with or without
`DOCKER_HOST`:

- The loop looks for it at start, before hello. No node can create it there, because `/var/run` is root's, so a socket
  found then fails every later clean-up. The pod serves its first node with no hello (see the last section) and ends.
- Clean-up looks again at release and fails when it finds one, logging the path.

The Docker executor points `DOCKER_HOST` at DinD over tcp and mounts no socket. On Kubernetes the agent container's
env and extra mounts come from the operator's PodTemplate, so whether it has a socket there is the template's choice.

### Every directory above a clone, up to /workspace, must let the agent reach and remake the clone

**Threat.** A DinD container runs as root and can bind-mount any directory of the workspace. Through one it can
`chown` or `chmod` a directory above a clone: a multi-repo run's `/workspace/repo`, or `/workspace` itself. The
release check looked only under each clone, so the pod was offered to the run's next node anyway. That node's reset,
or its fallback of `rm -rf` and a fresh `git clone`, then failed as uid 1000, and the run parked until a person
clicked Retry. A root loop's own clean-up made it worse: it removed, as root, a clone the agent could no longer reach,
so nothing under it was left to check.

**Mitigation.** At release, for every existing directory above each clone, up to and including `/workspace`:

- it must belong to root or to uid 1000;
- uid 1000 must be able to search it;
- the nearest one, where a fresh clone is made, must also be writable by uid 1000.

Otherwise clean-up fails and the pod ends, naming the directory. A Kubernetes emptyDir `/workspace` (root's, 0777) and
the Docker executor's `/workspace` (uid 1000's, from the image) both pass.

### A failed node's status is the pod's exit status

**Threat.** After a node's driver exited non-zero, the loop reported the node failed and ended its session, then
exited 0. The pod, and on Kubernetes its Job, then read as succeeded while its last node had failed. A pod without a
session exits with the driver's status, so an operator reading workload status saw the two kinds of pod disagree.

**Mitigation.** The loop still reports the failure through the node's callback and ends its session, then exits
with the driver's status. This holds on the warm path and for a pod that serves one node. A clean-up that fails after
a node that succeeded still exits 0.

### A pod that serves one node never says hello

**Threat.** Hello is what makes a pod claimable: a claim selects only a session that said hello and is `cleaning` or
`idle`. A pod that serves one node and says hello becomes claimable as soon as its node's callback moves the session
to `cleaning`. A claim that lands before the pod's own `end` binds a session the pod's `end` then cannot end, because
`end` never ends an unacknowledged claim. The pod exits; the claiming Worker waits out its whole 60 s handover,
abandons the claim and launches a pod. For a runtime without `reset`, every node of the run would pay that wait.

**Mitigation.** The loop's one-node path sends no hello. It is taken for a runtime without `reset`, for a `$HOME` the
loop cannot snapshot (unset, empty or `/` included), and for a docker socket at the default path found at start.

**Accepted.** Hello's other use is lost on that path. A warm pod whose hello is refused with 409, because its node was
paused or cancelled before the pod started, exits without running the node. A one-node pod runs the node anyway:

- a stop deletes the pod, unless it lands before the launch has created the pod;
- in that window the node runs until the pod's deadline, and the Worker may accept its secret: the launch caches it
  after the stop revoked it. The node is no longer live, though: the Worker serves its GitHub-token and model-proxy
  routes only to a live node, and the API server refuses its callback.

A pod without a session has always had the same window.

## Consequences

- On Kubernetes a failed node's Job ends `Failed` again, as it did before warm pods, when the driver's exit was the
  pod's. Nothing retries it (`backoffLimit` 0, `restartPolicy` Never), and the Worker reads no exit code to report a
  node. A cluster that alerts on failed Jobs alerts once per failed node again, for as long as the Job is retained
  (an hour by default). The failure tail reads `Error (exit code N)` instead of `Completed (exit code 0)`.
- The Docker executor's janitor ignores exit codes, so nothing changes there.
- A template that shares a docker socket at `/var/run/docker.sock` with the agent container gets no pod reuse.
- A self-hosted `/workspace` owned by a third uid, or one that is root's and not writable by uid 1000, gets no pod
  reuse.
- The release check runs `test` as uid 1000 once for each directory above each clone.

## Rejected alternatives

- **Emptying the default socket's daemon.** A root call to a unix socket is what
  [2026-12-11---03](2026-12-11---03-a-node-runs-as-the-agent-user-under-a-root-session-loop.md) refuses: a DinD
  container can replace the listener with one that answers that the daemon is empty. On a host's socket, emptying it
  would remove the host's containers.
- **Proving the socket is `DOCKER_HOST`'s daemon.** No cheap check proves it, and the socket can be replaced after the
  check.
- **Finding the socket only at release.** The pod would already have said hello, and each next node would wait out a
  handover to a pod that cannot be cleaned.
- **Setting a clone's parents right again as root.** Clean-up would `chown` or `chmod` state a DinD container wrote,
  which is the state root must not act on.
- **Requiring only search above a clone.** A reset that fails falls back to `rm -rf` and `git clone`, which also need
  write on the clone's nearest parent.
- **Hello, then the node, then `end`.** It reopens the claim race above.
- **Hello, then `end` at once, then the node.** A running node's session would read `ended`, the Worker's record of
  its finish would silently do nothing, and an `end` that does not land would reopen the claim race.
- **A hello that does not make the pod claimable.** It changes the session channel's contract with the Worker and the
  registry, for a window the node's liveness already covers.
