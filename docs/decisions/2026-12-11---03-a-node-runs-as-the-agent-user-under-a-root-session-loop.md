# A node runs as the agent user under a root session loop

**Status:** current; its clean-up refusals are extended by [2026-12-12---01](2026-12-12---01-warm-pod-clean-up-refusals-exit-status-and-one-node-pods.md); its statements that the loop logs a missing `DOCKER_CERT_PATH` at start and that a `DOCKER_HOST` other than tcp fails clean-up are partly superseded by [2026-12-12---02](2026-12-12---02-unreadable-dind-ends-a-warm-pod-at-start.md), under which the pod refuses both at start

## Context

[2026-12-11---01](2026-12-11---01-an-agent-pod-outlives-its-node.md) lets an agent pod serve its run's later nodes.
The pod's first process, the session loop, and every node it runs shared uid 1000. That record accepted what this
leaves open: a node can read the session token from `/proc/1/environ`, tamper with the loop's state files and its
`$HOME` snapshot, trace the loop on a host whose Yama `ptrace_scope` is 0, and plant a `~/.docker/config.json` that
the loop's `docker` reads.

The token is worse than that record judged, because it forges the run's next node. A hostile or prompt-injected agent
that has read it:

1. sends its own node's completion callback early, which moves the session to `cleaning`;
2. lets the run's next node, Code Review for example, claim this warm pod;
3. calls `/work` with the token, mints that node's secret and acknowledges its hash;
4. posts the next node's result, "approved", while the loop is still waiting for the agent to exit.

The review gate then passes on a result no reviewer wrote. Any AI node can run the shell command that starts this.

[2026-12-04---01](2026-12-04---01-the-agent-never-holds-the-claude-token-the-worker-adds-it.md) rejected a second
Linux user for keeping the Claude token from the agent, because the container would then start as root, and root
can inspect every process in it. That token no longer enters the pod. What root holds here is the loop's own: the
session token, its state and its snapshot.

## Decision

**The session loop runs as root, and every node as the agent user.**

- Both executors start the agent container as uid 0, with every capability dropped but `CHOWN`, `DAC_OVERRIDE`,
  `FOWNER`, `KILL`, `SETUID` and `SETGID`, and with no privilege escalation: `allowPrivilegeEscalation: false` on
  Kubernetes, `no-new-privileges` on Docker. All six are in Pod Security `baseline`'s allowed set, so a namespace
  enforcing `baseline` still admits the pod. The image keeps `USER 1000`, and the executor sets the user. The DinD
  sidecar is unchanged.
- A loop started as root runs as uid 1000 the driver, the runtime's `describe` and `reset`, and the swap of each
  clone's `.git`, through `setpriv --reuid=1000 --regid=1000 --init-groups --inh-caps=-all --no-new-privs`.
  `HOME`, `USER` and `LOGNAME` come from uid 1000's passwd entry.
- `env` and `setpriv` are named by absolute path, because the node's `PATH` is already in effect when they run. They
  run without the dynamic loader's variables (`LD_*`, `GLIBC_TUNABLES` and the like), which would load code into a
  root process; the node gets them back after the switch.
- A pulled node's work env never enters the root shell. It reaches the node only as `NAME=value` arguments to the
  `env` that runs after the switch, so no key can rename a variable of the loop, such as the command it switches
  with. The node's `JOB_SECRET`, `PATH`, `CHORUSKUBE_CONFIG`, `HOME`, `USER` and `LOGNAME` are always the loop's
  own. The work env must carry no secret: its values sit on the arguments of the root `env` and `setpriv`, and of
  the node's `env`, until each execs the next.
- The bounding set stays at the six. Changing it needs `CAP_SETPCAP`, which the pod lacks, and newer `setpriv`
  versions fail the whole switch when asked to. It does not matter: the switch to uid 1000 empties the node's
  permitted and effective sets, and `no_new_privs` stops any `exec` from granting a capability.
- At start the loop switches once for real, running `true` as uid 1000. When that fails, or uid 1000 has no passwd
  entry, it runs no node: it reports the first node failed with the secret and callback URL it holds, and exits.
- The loop's own commands come from `LOOP_PATH`'s directories, which must stay root's alone. No loop call runs a
  docker CLI plugin, which a node could plant in a plugin directory or behind one: `docker info` runs them all, so
  the loop reads DinD's swarm state from the daemon's `/info` with `curl` instead, from the same `DOCKER_HOST` and
  TLS material its docker uses. Its other docker commands (`ps`, `rm`, `swarm leave`, `plugin ls` and `plugin rm`,
  the prunes) run none, and a docker command added to the loop must not either. The `/info` read takes plain tcp
  or tcp with `DOCKER_TLS_VERIFY`, and never goes through a proxy, as the docker CLI's calls to its daemon don't.
  Any other `DOCKER_HOST` fails clean-up, and the pod serves one node. That includes a unix socket: one the sidecar
  shares through a volume can be replaced by a listener an unprivileged DinD container runs, which could then
  answer that the daemon is empty while its containers keep writing.
- The loop's own `HOME` is root's passwd home, so its `jq` never reads a `~/.jq` from a home a node can write.
- A node therefore cannot read the loop's `/proc/1/environ`, signal the loop or trace it, whatever the host's Yama
  setting, as long as it does not become root on its host. DinD can give it that on the Docker executor, and on
  Kubernetes without a sandboxed container runtime, as `SECURITY.md` says.

**The loop's own files move out of the node's reach**, to `/run/choruskube`, which root owns:

- `loop/`, mode 0700: the work, the Worker's answers, and an empty Docker client config that the loop's `docker`
  calls use as `DOCKER_CONFIG`, so neither a node's `~/.docker` nor the pod's `DOCKER_CONFIG` reaches them. They keep
  the `DOCKER_HOST`, `DOCKER_TLS_VERIFY` and `DOCKER_CERT_PATH` the pod started with. A pod whose DinD uses TLS
  without `DOCKER_CERT_PATH` relies on certificates in the client config dir, which the loop's is not: the loop logs
  this at start, its clean-up then fails, and the pod serves one node;
- `home/`, mode 0700: the `$HOME` snapshot;
- `config.json`, mode 0644: the node's configuration, which `CHORUSKUBE_CONFIG` names. The node can read it but not
  write it.

Nothing of the loop's stays in `/tmp`.

**Clean-up runs as root.** Each rule changes only where root can do what the node's uid could not:

- Killing leftovers reaches every process but the loop's own, as before, because root can signal uid 1000.
- In `/tmp`, clean-up removes what uid 1000 owns and keeps what the image put there, owned by root or another uid.
- Before the runtime's reset, clean-up removes whatever under a clone uid 1000 does not own, such as a DinD
  container's output through a bind mount. A mount under a clone keeps what it holds. The pod ends at release only
  when another uid's directory is still there afterwards. It no longer ends whenever a clone holds one.
- The `$HOME` restore keeps each entry's owner, including a directory it has to recreate.
- No clean-up step follows a symlink a node planted:
  - `rm -rf` and `find` never follow one;
  - `chmod` is given only real directories, and `chown` runs with `-h`;
  - a clone whose path runs through a symlink ends the pod before any step acts on it.
- Every node process is dead before clean-up starts. Before the file steps, DinD leaves any swarm, loses its plugins
  and every container, and must list no container after a 2 s settle. Otherwise clean-up fails and the pod ends, so
  no service, plugin or restarted container keeps writing behind those steps.
- Each of the loop's docker calls is bounded at 60 s. Once one runs out of time the rest fail at once, and so does
  clean-up, so a wedged daemon ends the pod within about a minute instead of at the pod's deadline.
- A volume prune that fails now fails clean-up and ends the pod. The network prune stays best effort.

**Accepted residual: DinD.** A node can start a privileged container through the DinD daemon and, with documented
flags alone (`--privileged --pid=host`, then `nsenter`), enter the sidecar's namespaces and, once out of the inner
container's cgroup, keep a root writer on the shared workspace after clean-up, so a later node in the same pod runs
on planted content. It takes no exploit, only a deliberate act. It is accepted because on the Docker executor, and on
Kubernetes without a sandboxed runtime, the same flags already give the node root on the host. On the hosted
Platform Fleet, whose sysbox runtime keeps the node off the host, this residual is the whole gap the session loop
leaves open between nodes of a run.

**A loop started as uid 1000 shares that uid with its nodes, as before.** An executor that starts the container as
uid 1000 gets a loop that keeps its state in `/tmp`, and every risk
[2026-12-11---01](2026-12-11---01-an-agent-pod-outlives-its-node.md) accepted for the loop's uid still holds for that
pod. Its clean-up changed in two ways, the same as a root loop's: DinD is emptied as above, and a failed volume prune
ends the pod.

**The rollout is staged, in this order, with no guard in code:**

1. The loop and image change ships first. The Kubernetes executor still starts the container as uid 1000; the
   Docker executor sets no user, so the image's last `USER` decides, which is uid 1000 for the published images.
   Those pods run their loop in the same-uid mode above, so nodes still share the loop's uid, and the accepted risks
   of [2026-12-11---01](2026-12-11---01-an-agent-pod-outlives-its-node.md) still hold. On Docker, an image whose
   last `USER` is root already runs a root loop.
2. Project images are rebuilt on the new agent base, so every image carries a loop that drops to uid 1000.
3. The executors start the agent container as root, with the six capabilities. From here every pod of a rebuilt
   image runs its nodes under another uid than its loop, and the risks this record supersedes are removed.

Two kinds of image never drop to uid 1000, and from the third step the executors start them as root anyway: one that
is not rebuilt before that step, which keeps its old entrypoint, and one whose `ENTRYPOINT` bypasses the session
loop:

- their nodes run as root in their container, with the six capabilities and no way to gain more, so a script node
  runs as root;
- an AI node on Claude Code fails at once, because Claude Code refuses `--dangerously-skip-permissions` as root.
  This was verified with Claude Code 2.1.280 in the claude-code image.

## Consequences

- A node reads its configuration from `/run/choruskube/config.json` on a pod whose loop runs as root, and from
  `/tmp/choruskube-node/config.json` on one whose loop runs as uid 1000. `CHORUSKUBE_CONFIG` names it in both cases.
- On a root loop, a clone holding DinD output no longer costs the pod its reuse, unless the output lies inside a mount
  under the clone. Clean-up keeps a mount's contents, and such output then ends the pod.
- A pod whose clone path a node redirected through a symlink ends at release.

## Supersedes

- [2026-12-11---01](2026-12-11---01-an-agent-pod-outlives-its-node.md), from the rollout's third step on:
  - its accepted risks that a later node can read the session token from `/proc/1/environ`, tamper with the loop's
    state files, trace the loop on a host whose Yama `ptrace_scope` is 0, and plant the Docker client config the
    loop's `docker` reads. They now hold only on a pod whose loop started as uid 1000;
  - its rule that clean-up removes the `/tmp` entries the loop's uid owns, now the entries uid 1000 owns;
  - its rule and consequence that a directory owned by another uid in a clone ends the pod at release. On a root
    loop, the pod now ends only when clean-up cannot remove that directory, or when it lies inside a mount under
    the clone, whose contents clean-up keeps.
- [2026-12-11---01](2026-12-11---01-an-agent-pod-outlives-its-node.md), for every loop: its best-effort volume prune,
  and with it the accepted risk that DinD volumes a prune failed to remove reach the next node. A failed volume prune
  now ends the pod.

## Rejected alternatives

- **Keep the same uid, as an accepted risk.** Every AI node can run the shell command that starts the forged
  sequence above, so the review gate would protect nothing against a hostile agent.
- **The token from a hello exchange.** The Worker would hand the loop its token in the answer to hello, so
  `/proc/1/environ` would not hold it. A node with the loop's uid could still read the loop's memory on a host whose
  Yama `ptrace_scope` is 0, a setting the deployment does not control. The loop's state, snapshot and Docker client
  config would stay open to the node as well.
- **A pod-level kill switch.** A switch that turns pod reuse off where the risk is not acceptable. It removes the
  risk only by removing the reuse [2026-12-11---01](2026-12-11---01-an-agent-pod-outlives-its-node.md) exists for,
  and it leaves the risk wherever reuse stays on.
- **Don't reuse a pod that runs DinD.** It closes the DinD residual fully, but most runs would lose warm pods.
- **A rollout guard.** The Worker would launch as root only an image that declares it drops to uid 1000, and any
  other image as uid 1000. Rejected to keep the change simple: the staged rollout gets the same order without code.
  It leaves only the image not rebuilt before the third step, described under the rollout above.
