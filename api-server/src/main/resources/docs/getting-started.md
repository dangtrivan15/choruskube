<!-- DO NOT add a # H1 heading here — the title comes from index.json and is rendered by the web UI -->

## Overview

Welcome to ChorusKube — an AI-powered software delivery platform that orchestrates multi-step
development workflows using Temporal, Kubernetes, and large language models. This guide walks
you through running your first automated workflow.

## Prerequisites

Before you begin, make sure you have:

- A running ChorusKube stack (see the project README for the local Docker Compose quick start)
- A supported modern browser (Chrome, Firefox, Edge, or Safari)

ChorusKube's open-source core runs **single-tenant**: there is no login or identity
provider. Opening the web UI drops you straight into the dashboard, scoped to the
built-in workspace.

## Opening the Dashboard

Navigate to the web UI (by default `http://localhost:33000`). There is no sign-in
step — the single-tenant core resolves every request to the built-in workspace, so
you land directly on the dashboard.

## Your First Workflow Run

Follow these steps to kick off your first automated workflow end-to-end.

### Step 1 — Create an Epic, a Story, and a Task

1. Open **Roadmap** from the navigation menu (☰ at the top left).
2. Click **New Epic**. Enter a title (e.g., "Add user authentication"), a description, an
   optional motivation, and pick the **Git Repository** or **Repository Group** it targets.
   Click **Create**.
3. Open the Epic you just created, click **New Story**, and give it a title and description.
4. Open that Story, click **New Task**, and give it a title and description. A Story's run plans
   and builds its Tasks, so a Task is never started on its own. You can also leave the Story
   without Tasks and let its run's plan propose them.

### Step 2 — Run the Story

1. Open the Story and click **Start run**, then confirm. This starts a story run against the
   repository from the Story's Epic: it plans the Story, builds every Task in the plan, reviews and
   tests the result. To run any other template on a repository, navigate to **Runs**, click
   **Start**, and pick a **Workflow Template** there; that run is not linked to a Story.
2. The run appears immediately on the **Runs** page with status **Running**. It first writes a
   plan and stops at **Approve Plan**: read the plan and approve it (see Step 4 for how approvals
   work). Approving fixes the Tasks the run builds, and each one moves to `in_progress` when the run
   starts it.

### Step 3 — Monitor the Run

1. Click the run row to open the **Run Monitor**.
2. The DAG view shows each workflow node (AI agents, human gates, script nodes) with its live
   status, written on the node and shown in its color:
   - Pine blue — **running**: the node is executing
   - Teal — **completed**: the node finished successfully
   - Rose red — **failed**: the node encountered an error
   - Gold — **awaiting human**: a human gate is waiting for your decision
   - Grey — **pending** or **skipped**; a **paused** node is grey too and carries ⏸
3. Click any node to open its details panel and follow its logs in real time.

### Step 4 — Handle Approval Requests

If the workflow reaches a **Human Gate** node:

1. The top bar shows how many gates are awaiting approval, and **Approvals** in the navigation
   menu carries the same count.
2. Navigate to **Approvals** and open the pending request.
3. Review the context, attached artifacts, and AI agent output.
4. Click **Approve** or **Reject** — the workflow continues based on your decision.

### Step 5 — Review the Result

Once all nodes complete:

1. Return to the **Runs** page and click the completed run.
2. In the **Run Monitor**, each node shows its final status.
3. If an AI agent opened a Pull Request, the PR link appears on the line of facts under the run's
   title (on a phone, under **Run info**).
4. Browse output artifacts in the node detail panel.

## Navigating the Interface

### Navigation Menu

The navigation menu opens from ☰ at the top left. On a wide screen, clicking ☰ pins it beside the
page.

| Section | Purpose |
|---|---|
| **Analytics** | View run trends and performance metrics |
| **Roadmap** | Organize work as Epics, Stories, and Tasks, and start runs from a Story |
| **Approvals** | Respond to pending human gate requests |
| **Runs** | List all workflow runs; start a new run |
| **Software Projects** | Repositories and repository groups |
| **Documentation** | This documentation (you are here) |
| **Autopilot** | Let ChorusKube start story runs on its own |

### Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `g r` | Go to Runs |
| `g a` | Go to Approvals |
| `g m` | Go to Roadmap |
| `g n` | Go to Analytics |
| `g g` | Go to Software Projects |
| `g d` | Go to Documentation |
| `g p` | Go to Autopilot |
| `t t` | Toggle the theme |
| `?` | Show keyboard shortcuts |
| `Ctrl/Cmd + K` | Open the command palette |

## Key Concepts

| Concept | Definition |
|---|---|
| **Workflow Run** | A single execution of a graph template against a target repository |
| **Node** | A unit of work within a run (AI agent, script, human gate, parallel split/join) |
| **Graph Template** | The reusable workflow definition — a directed acyclic graph of nodes and edges |
| **Epic** | The top-level backlog item (title, description, motivation) that targets a Software Project and contains Stories |
| **Story** | A grouping of related Tasks underneath an Epic, and the unit a run starts from: one story run plans, builds and merges its Tasks |
| **Task** | The leaf of the Roadmap hierarchy — delivered by its Story's run, and the only item with a status of its own |
| **Human Gate** | A workflow node that pauses execution and waits for a human approval decision |
| **Agent Node** | A node that spawns an AI agent pod (Claude Code) to perform work autonomously |
| **Repository Group** | A named collection of Git repositories targeted together in a multi-repo run |

## Architecture Overview

The following diagrams show how requests flow through the system.

```mermaid
sequenceDiagram
  participant C as Client
  participant A as API
  C->>A: GET /api/runs
  A-->>C: 200 OK list of runs
```

```mermaid
sequenceDiagram
  participant W as Worker
  participant DB as Database
  W->>DB: INSERT workflow_run
  DB-->>W: run_id
```

For further reading, see the [Features Overview](/docs/features) page or visit
the [project repository](https://github.com/dangtrivan15/choruskube).

## Next Steps

Now that you have completed your first run, explore these topics:

- [Workflow Templates](workflow-templates) — learn how to read and design graph templates
- [AI Agent Nodes](ai-agent-nodes) — understand what agent pods do and how to guide them
- [Running Workflows](running-workflows) — monitor a run and respond to its human gates
- [Multi-Repo Support](multi-repo-support) — run workflows across multiple repositories
- [Best Practices](best-practices) — recommended patterns for production use
