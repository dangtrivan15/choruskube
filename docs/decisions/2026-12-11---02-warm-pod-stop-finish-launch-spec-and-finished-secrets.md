# A Worker stops Fleets together, records any pod's finish, matches the registry login and refuses finished secrets

**Status:** current; its re-check through the executor and the api-server is superseded, from the release in which the Worker stops minting, by the registry check in [2026-12-12---03](2026-12-12---03-a-nodes-secret-is-minted-in-its-pod-and-checked-against-its-session.md); its guarantees stand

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

**A finished node's secret stops working on every Worker process.**

- A process that finished the node refuses the secret at once, before any lookup. It marks the execution finished
  only after its callback has completed or failed the activity, after a callback refused as already finalized, or in
  `DeleteAgentJob`. A lookup that began before the mark cannot cache the hash after it.
- The mark covers the execution even when that process never cached its hash, as with `DeleteAgentJob` on a replica
  that never saw the node. Only a launch or a handover of the execution on that process lifts it. An execution never
  gets a second secret elsewhere: a node activity is not retried, and a pause or a quota resume creates a new
  execution.
- A marked execution is remembered for 24 h, which outlasts both places a hash can be recovered from: the api-server
  answers only for a pending or running node, and the executor only until the workload's retention removes it.
- Any process trusts a cached hash for a minute, then checks it with the api-server again. On a warm pod the executor
  holds no secret for the node, so the check reaches the api-server's pending-or-running gate. A process that never
  saw the finish therefore stops accepting the secret within about a minute of the api-server recording it.
- While the api-server cannot be asked, a process keeps accepting a hash it has already verified, because a node's
  final callback is not retried. A finished secret can therefore outlive the minute for as long as the api-server
  is unreachable.

Before, a finish only dropped the cached hash on the process that saw it. Any other process that had cached the hash
kept accepting the secret for its whole life. The GitHub-token route also now requires the node to be pending or
running, as the model proxy already did, except while the api-server cannot answer for a node this Worker launched.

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
- **Remembering finished secrets in the registry.** It would be one more write on every finish. The minute's re-check
  already bounds how long a process that did not see the finish accepts the secret, to about a minute after the
  api-server records it. The local mark only closes the window before that record.
- **Marking only the finished secret's hash.** A finish on a process that never cached the hash, such as
  `DeleteAgentJob` on another replica, would mark nothing, and a lookup already in flight could cache the hash after
  the finish.
- **Dropping a cached hash outright after a minute.** During an api-server outage every live node's final callback
  would be refused, and that callback is not retried.
- **Remembering finished secrets forever.** Memory would grow with every node a Worker ever served, while 24 h
  already outlasts every source a hash can be recovered from.
