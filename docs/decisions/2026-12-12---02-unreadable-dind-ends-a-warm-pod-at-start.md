# A warm pod whose DinD clean-up can never read serves one node and never says hello

**Status:** current

## Context

[2026-12-11---03](2026-12-11---03-a-node-runs-as-the-agent-user-under-a-root-session-loop.md) has the loop read DinD's
swarm state from the daemon's `/info` over tcp, with the TLS material the pod started with, and fail clean-up for any
other `DOCKER_HOST`. [2026-12-12---01](2026-12-12---01-warm-pod-clean-up-refusals-exit-status-and-one-node-pods.md)
refuses a docker socket at the default path at start, and has a pod that cannot be reused serve one node with no hello.
This entry adds two more conditions of the same kind.

## Decision

**The problem.** Clean-up empties DinD so the next node cannot see the last one's containers, volumes or swarm. When it
cannot read DinD's state it fails and the pod ends, so nothing is exposed: that is already what happens, at the first
release. What is lost by finding the condition that late is one wasted claim and a 60 s handover wait.

**Two conditions make every clean-up fail:**

- a `DOCKER_HOST` that is not `tcp://`, the only form the loop reads;
- `DOCKER_TLS_VERIFY` set while the certificate directory holds no readable `ca.pem`, `cert.pem` and `key.pem`. The
  directory is `DOCKER_CERT_PATH`, or the docker client config dir when that is unset, which for a root loop is its
  own and empty.

**Both are checked at start**, and the pod then serves one node and never says hello, as for a default docker socket.

**Why at start, not at the first release.** Neither condition can change after the pod launches: the environment and
the loop's own config dir are fixed, and a node cannot add a certificate the loop reads. A pod that said hello would
be offered a next node by a claim, then end at release, and the claimed node would wait out the 60 s handover before
the Worker launched another pod. Refusing at start costs that node nothing.

## Consequences

- Replaces the loop's at-start warning for TLS without `DOCKER_CERT_PATH`, which let the pod say hello and fail at
  release.
- A pod with DinD TLS must have its client certificates in `DOCKER_CERT_PATH`, with all three files readable by the
  loop, to be reused.

## Rejected alternatives

- **Keep the start-time warning and refuse only at release.** The pod says hello, a claim lands on a pod that is about
  to end, and the claimed node waits out the 60 s handover before the Worker launches another pod.
- **Fail the first node too.** That costs a node that would otherwise run. The refusal should cost only reuse, so the
  first node still runs and the pod ends after it.
