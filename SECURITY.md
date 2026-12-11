# Security Policy

Thanks for helping keep ChorusKube and its users safe.

## Supported versions

Security fixes target the latest release and the latest `main`. Older
versions are not maintained.

## Reporting a vulnerability

**Please do not open a public issue or pull request for a security problem.**
Public reports give attackers a head start before a fix is available.

Report privately through either channel:

- **Preferred:** GitHub private security advisories — open the repository's
  **Security** tab and choose **Report a vulnerability**.
- **Fallback:** email **dangtrivan15@gmail.com**.

Include enough detail to reproduce — affected component, version or commit,
and the steps involved. A proof of concept helps but is not required.

We will acknowledge your report promptly and keep you updated as we
investigate and prepare a fix.

## Disclosure

We follow coordinated disclosure: our target is **90 days** from the initial
report to a public fix and disclosure. We will work with you on timing and
credit you for the report unless you prefer otherwise.

## Scope

This policy covers the components in this repository:

- **api-server** (Spring Boot)
- **orchestrator** (Go / Temporal)
- **worker** (Go)
- **web-ui** (React)
- the **agent images** (`agent-images/`)

## Threat model

The open-source core runs **single-tenant** on a trusted developer machine, on a
network its operator trusts. By design it boots with the API open
(`AUTH_ENABLED=false`), and the compose stack publishes its services' ports on all
of the host's interfaces, the database and Temporal included, with development
credentials. It is not hardened for exposure to untrusted networks, and every
request is scoped to a single seeded "system" organization.

Inside a compose stack every container shares one network, so an agent container
can reach the database, Temporal and every port of the object store, not only
the presigned URLs it is handed. The stack is a trusted environment, not a
security boundary between its containers
([why](docs/decisions/2026-11-28---01-compose-stacks-are-a-trusted-environment-not-a-boundary.md)).

The same holds for every core install, including a Worker running the
Kubernetes executor in the operator's own cluster. Core treats agents as the
operator's own and ships no network policy between them and the services it
runs. Keeping agents that are not trusted away from the database, Temporal or
other runs is the job of a deployment built for that, with its own controls.

**One exception holds on every Fleet with an upgraded Worker: the agent can't
read the Claude token.**
"The agent" is the model, every command it runs and every hook a repo commits.
The Worker keeps the token in its own memory and adds it to each model call the
agent makes through the Worker. The agent's pod or container holds only a
stand-in, its execution's own `JOB_SECRET`
([why](docs/decisions/2026-12-04---01-the-agent-never-holds-the-claude-token-the-worker-adds-it.md)).

What that does not protect:

- **Using Claude.** An agent can make model calls through the Worker while its
  execution runs. It can't take the token away. While the api-server can be
  reached, its stand-in stops working within a minute of the execution ending.
  During an api-server outage, the Worker that launched the execution keeps
  admitting it until the execution reports back or the api-server answers again.
- **Root on the Worker's machine.** Anything that becomes root on the machine
  running the Worker can read the Worker's memory, the token included. An agent
  can get there with the Docker executor and DinD, when the Worker shares the
  host, and on Kubernetes without a sandboxed container runtime, when the Worker
  runs on a node the agent can take over. These are the operator's own
  machines; the Worker neither warns nor refuses.
- **The hosted Platform Fleet** runs agents under a sandboxed container runtime
  (sysbox) and does not keep its Worker off the nodes agents run on. There the
  guarantee holds as long as that runtime keeps agents from escaping to the node.

**A second exception holds where an agent pod's session loop starts as root: a
node can't read the pod's session token or reach the loop's state.**
A pod can serve several nodes of one run in turn. Its session loop, the pod's
first process, holds the session token and keeps the state that cleans the pod
between nodes. Started as root, it runs every node as uid 1000, so a node can't
read the loop's environment, signal it, or reach its state or its `$HOME`
snapshot. Without this a node could forge the result of the run's next node
([why](docs/decisions/2026-12-11---03-a-node-runs-as-the-agent-user-under-a-root-session-loop.md)).

What that does not protect:

- **A pod whose loop starts as uid 1000**, or an image whose entrypoint is not the
  session loop. Its nodes share the loop's uid, or run as root.
- **Root on the host.** As above, anything that becomes root on the machine the
  pod runs on reaches every process in it.
- **DinD.** A node can start a privileged container through the DinD daemon and,
  with documented flags alone (`--privileged --pid=host`, then `nsenter`), enter
  the sidecar's namespaces and, once out of the inner container's cgroup, keep a
  root writer on the shared workspace after clean-up, so a later node in the
  same pod runs on planted content. It takes no
  exploit. This is accepted: on the Docker executor, and on Kubernetes without a
  sandboxed runtime, the same flags already give root on the host. On the hosted
  Platform Fleet, whose sysbox runtime keeps the node off the host, it is the
  whole gap left between nodes of a run.

Please assume this posture when reporting. "The API has no authentication" and
"an agent container can reach another service in the stack" are expected
behavior for local single-tenant use, not vulnerabilities. Reports that
meaningfully break this model — for example, an agent escaping its container
onto the host, an agent reading the Claude token, a node reaching its pod's
session token under a root session loop, secret leakage, or remote code
execution — are in scope and very welcome.
