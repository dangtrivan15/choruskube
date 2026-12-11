# A Worker stops Fleets together, records any pod's finish, matches the registry login and refuses finished secrets

**Status:** current

## Context

[2026-12-11---01](2026-12-11---01-an-agent-pod-outlives-its-node.md) let an agent pod serve its run's next nodes. Four
of its mechanics fell short once pods outlived their nodes:

- A Worker stopped its Fleets one after another, each waiting up to 90 s for a handover in flight.
- Only the Worker process that launched or handed over a node recorded its finish on the pod's session.
- The launch spec a claim matches on left out the registry login a pod keeps.
- A later node on the same pod can hold an earlier node's secret.

## Decision

**A Worker stops all its Fleets at once.** A stop takes the callback server's drain plus about 90 s, however many
Fleets the Worker serves. Before, it could take the drain plus N × 90 s, and a grace period sized for one Fleet cut a
later Fleet's handover and failed that node.

**Any Worker process records a warm pod's finish.** A callback that finds no pending entry for its node uses the
process's own api-server client. Every Fleet a process serves shares that client, and the api-server still authorizes
each call against the run's Fleet. Before, a callback on another replica, or after a restart, skipped the finish. The
pod's release then lost, nothing could claim the pod, and the run's next node launched a new one.

**The launch spec includes the registry login's host and user**, taken from the credentials the pod is actually
launched with, and whether there is a login at all. A pod keeps that login as its image pull secret and its Docker
client config, so a node whose login names another registry or user must not reuse it. The password stays out of the
spec, because the spec is stored in `agent_session`, and a hash of a weak password can be brute-forced. A pod launched
before a password-only rotation therefore keeps the old password until it ends.

**A Worker process refuses a node's secret once the node finished there.** A completed, failed, empty-result or
quota-parked callback, or `DeleteAgentJob`, marks the execution finished on that process for 24 h. That outlasts both
places a hash can be recovered from: the api-server answers only for a pending or running node, and the executor only
until the workload's retention removes it. A marked secret is refused before any lookup. A lookup that began before
the mark cannot cache the hash after it. Only a launch or a handover of the same execution clears the mark. Before,
the finish only dropped the cached hash, so a lookup in the seconds before the api-server recorded the finish could
cache it again for the life of the process. The GitHub-token route also now requires the node to be pending or
running, as the model proxy already did.

## Supersedes

- [2026-12-11---01](2026-12-11---01-an-agent-pod-outlives-its-node.md):
  - its statement that a Worker stops its Fleets in turn and can need the drain plus N × 90 s;
  - its launch spec's list of what the hash covers;
  - its consequence that a callback handled by a process that did not launch or hand over the node does not record
    the finish.

## Rejected alternatives

- **Keeping the registry password in the launch spec hash.** It would store a hash of the password at rest, where a
  weak one can be brute-forced.
- **A keyed hash of the password.** A per-process key gives each replica and each restart its own spec, so a pod could
  never be reused by any other Worker process.
- **Sizing the stop grace period at N × 90 s.** It puts the cost on every deployment that serves several Fleets, for
  stops that need not wait in turn.
- **Remembering finished executions in the registry.** The api-server already refuses a node that is not pending or
  running, which is what protects a process that did not see the finish. The local mark only closes the window before
  the api-server records it.
- **Remembering finished executions forever.** Memory would grow with every node a Worker ever served, while 24 h
  already outlasts every source a hash can be recovered from.
