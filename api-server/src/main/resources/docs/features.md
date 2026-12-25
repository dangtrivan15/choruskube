<!-- DO NOT add a # H1 heading here — the title comes from index.json and is rendered by the web UI -->

## Overview

ChorusKube is an AI-powered software delivery platform. This page provides a high-level tour of
all major capabilities. Click any feature name to read the dedicated guide.

## Core Features

| Feature | Description | Guide |
|---|---|---|
| Workflow Templates | Directed-acyclic-graph (DAG) templates define reusable automation pipelines | [Workflow Templates](workflow-templates) |
| AI Agent Nodes | Claude Code agent pods that write code, commit changes, and open PRs autonomously | [AI Agent Nodes](ai-agent-nodes) |
| Human Gates | Pause points requiring a human approval before the workflow continues | [Running Workflows](running-workflows) |
| Multi-Repo Support | Run workflows across multiple repositories using Repository Groups | [Multi-Repo Support](multi-repo-support) |
| Analytics | Run counts and durations, a run trend, template and node results, bottlenecks, and roadmap throughput | [Analytics](analytics) |
| Pull Request Tracking | Capture and display PR URLs opened by agent nodes in the run detail view | [Running Workflows](running-workflows) |
| Roadmap | Epic → Story → Task backlog hierarchy, with each Story delivered by a story run | [Roadmap](roadmap-and-proposals) |
| Story runs | One run per Story plans its Tasks, builds them in parallel, reviews, tests and merges them | [Roadmap](roadmap-and-proposals) |

## AI-Powered Agents

Each AI node in a workflow run spawns a **Claude Code agent pod** that:

- Reads context from `$CHORUSKUBE_CONFIG` when set, else `/workspace/config.json`, and the accumulated run log (a pod may serve several
  nodes of its run, and `/workspace/config.json` holds only its first node's)
- Writes output files to `/workspace/out/`
- Commits code changes to a working branch
- Opens a Pull Request via the GitHub API
- Submits a routing decision (`report-result`) that controls which edge the workflow follows next

See [AI Agent Nodes](ai-agent-nodes) for the full lifecycle.

## Human Gates

**Human Gates** pause a workflow at a designated node and notify reviewers via the **Approvals** page.
Reviewers can:

- Read the AI agent's output and attached artifacts
- Approve or reject the gate — the workflow routes accordingly

See [Running Workflows](running-workflows) for details.

## Multi-Repo Support

A single workflow can operate across multiple repositories simultaneously using **Repository Groups**.
Each repository gets its own Kubernetes namespace with provisioned RBAC and network policies.
The agent workspace exposes all repos under `/workspace/repo/<name>/`.

See [Multi-Repo Support](multi-repo-support) for setup and best practices.

## Analytics & Observability

The **Analytics** page has a period selector on its toolbar (24 hours, 7 days, 30 days or 90 days) and shows:

- One row of six numbers: Runs, Completed (with its share of all runs), Failed, and Avg, P50 and P95 duration
- A run trend chart over the period
- Per-template results, and a Bottlenecks chart of the ten slowest node labels
- Per-node execution results and timings
- Tasks right now, and Task Throughput from the roadmap
- Resource Usage last, only in builds that serve quotas; a note at the top of the page names any quota at 80% or more of its limit

See [Analytics](analytics) for interpretation guidance.

## Pull Request Tracking

When an AI agent opens a Pull Request, the PR URL is captured and displayed in the **Run Monitor**
alongside the node that created it. All PR links are accessible from the run detail view, each
showing a Merged / Open / Closed state badge.

Approving a human gate configured to merge pull requests (the Final Approval of Feature Development
and of a story run) merges every registered PR before the run completes. If GitHub refuses a merge — a draft PR,
conflicts, a missing approving review — the reason is shown and the gate stays open; PRs already
merged are skipped on a retry.

## Roadmap

The **Roadmap** page organizes work as **Epics** containing **Stories** containing **Tasks**.
Work starts from a Story: one story run plans and builds all of its Tasks (see below). An Epic's
and a Story's status and progress are derived automatically from their descendant Tasks rather
than set by hand. Every story run that worked on a Task stays visible in that Task's run history.

See [Roadmap](roadmap-and-proposals) for usage.

## One Run per Story

Work on a Story runs as one **story run**: it plans the Story, builds every Task in the plan, and
merges the result.

```mermaid
flowchart TD
  PL["Plan"] -->|ready| AP["Approve Plan"]
  AP -->|approved| BU["Build"]
  AP -.->|redraft| PL
  BU -->|built| RV["Review"]
  BU -.->|replan| PL
  RV -->|approved| TE["Test"]
  RV -.->|revised| RV
  RV -.->|replan| PL
  TE -->|passed| FA["Final Approval"]
  TE -.->|failed| BU
  FA -.->|rereview| RV
  FA ==>|approved| EN(("End"))
  AP ==>|blocked| EN
  BU ==>|blocked| EN
  PL & BU & RV -.->|escalate| SU["Supervisor"]
  SU -.->|re-route| PL & AP & BU & RV & TE & FA
```

Solid lines move the run forward, dotted lines send it back, and thick lines end it. The
**Supervisor** is a person: an agent node escalates to it, and it routes the run back to any node
but End.

- **Plan** reads the Story, its open Tasks and the plan the Story's last completed run recorded,
  and writes a plan: the Tasks it keeps, those it drops with a reason, and any new ones it
  proposes.
- **Approve Plan** is yours: approve the plan, or send it back with **redraft** and your guidance.
- **Build** builds each Task on its own branch, several at a time, merges them into one story
  branch per repository, and opens one pull request per repository.
- **Review** reads the whole Story's change in a fresh session. **Test** runs every repository's
  tests on the story branch.
- **Final Approval** is yours again: approving merges the pull requests.

**The run's Task set.** Approving the plan fixes the Tasks the run must deliver. Each moves through
**planned**, **started**, **built** and **merged**, and the run's page shows them as a checklist.
Build cannot finish while a Task is not merged, and Test sends the run back to Build when a Task's
commit is missing from the tested branch. A Task closes `done` only when the run finishes with
every pull request merged; a Task the run started but did not merge goes back to `backlog`. A Task
you add to the Story after approving the plan waits in `backlog` for the Story's next run, unless
the run plans again: that plan must keep it, or approving it deletes the Task.

**Approving a plan deletes the Tasks it leaves out.** An open Task of the Story that the plan does
not keep is deleted when you approve, unless it was merged in this run or has a live run of its
own; its open GitHub issue is closed. **Approve Plan** lists these Tasks, each with the plan's reason,
before you click. A plan that drops a Task already merged in the run is refused.

**A run whose work waits elsewhere ends `blocked`.** When a Task in the set, the Story or its Epic
waits on unfinished work outside the Story, the run ends `blocked` instead of going on: at
**Approve Plan**, which shows those blockers before you approve, or from Build when one appears
later. A blocked approval still deletes the Tasks the plan left out. The **Autopilot** starts the
Story again once its blockers are done, and you can start it again by hand.

Each completed story run records its approved plan as the Story's next version, shown in the
Story's **Spec** panel, and the Story's next run plans from it. The **Autopilot** starts story runs
in its Epic and Story order once a Story's blockers are done. It does not start a Story again after
its last story run failed or was cancelled: you start that one by hand.

Feature Development remains available for runs started from the **Runs** page without a Story.

## Approval Flow

A typical Human Gate approval is a short exchange between a reviewer and the API server:

```mermaid
sequenceDiagram
  participant actor as Reviewer
  participant API as api-server
  actor->>API: Approve or reject
  API-->>actor: 200 OK
```

## Single-Tenant Workspace

The open-source core runs **single-tenant**: there is no identity provider, login, or
organization management. Every request is scoped to one built-in workspace; repositories
and credentials are configured for that workspace.
