<!-- DO NOT add a # H1 heading here — the title comes from index.json and is rendered by the web UI -->

## Starting a Workflow Run

### From the Roadmap Page

Two templates start only from the Roadmap:

- **Story Run** — navigate to **Roadmap**, open the Epic and the Story you want to deliver, and
  click **Start run** on the Story. Confirm in the **Start a story run** dialog: the target **Git
  Repository** (or Repository Group) comes from the Story's Epic. The run plans the Story, then
  builds, reviews and tests every Task in the plan. It is linked to the Story, and appears in the
  run history of each Task it works on.
- **Delivery Check** — click **Close as delivered** on a Task whose work merged outside ChorusKube,
  and list its pull requests. The run checks that each one is merged and closes the Task.

### From the Runs Page

1. Open **Runs** from the navigation menu (☰).
2. Click the **Start** button in the top-right corner.
3. Fill in the **Start Run** dialog — template and repository — then click **Start**. A run
   started this way is not linked to any Story or Task. Story Run and Delivery Check are listed but
   disabled, each with where it starts from. An upgraded install also lists the older templates
   that story runs replaced, disabled and marked retired.

### Selecting a Git Repository

- If the template targets a single repository, select any Git Repo configured in your organization.
- If the template uses parallel fan-out, select a **Repository Group** — the workflow branches once per repo in the group.
- Only repositories with completed provisioning (namespace, RBAC) are shown in the selector.

## Monitoring a Run

### The Run List Page

The **Runs** page shows all workflow runs with their current status, start time, template name,
and linked repository. Click any row to open the **Run Monitor**.

### The Run Header

The top of the Run Monitor names the run and what it belongs to:

- **A breadcrumb** above the title names the run's software project and, for a run on a Story or a
  Task, links its Epic › Story (› Task) chain.
- **The title** is the run's name; a story run that keeps its generated name is titled by its
  Story.
- **One action** sits beside the title when the run's state calls for one: **Review …** while a
  gate waits for you, **Retry …** when a node failed and the run awaits a retry, and **Resume**
  when the run is paused. **Rename**, **Pause** and **Cancel run…** are in the **⋯** menu beside it.
- **A line of facts** under the title shows the run's status, its template when the title is not
  the template's name, its short id, a story run's Task progress, any linked pull requests, the
  Autopilot when it started the run, when the run started (or was created), and a **Request** link
  that opens the feature request.

On a phone the header is compact. A bar under it has a **Run info** button that opens the
request, the software project, the Epic › Story › Task chain and the pull requests in a sheet, plus a
**Review …** (or **Failed: …**) button whenever a node needs you.

### The Attention Banner

On a wider screen, when a node needs you, a banner above the graph names it: that it failed, when,
and the first line of its error, or how long it has been waiting for review. It counts any other
node that needs you (**+1 more**) and links to the node (**View logs** or **Review**), unless the
header's **Review …** button already opens the same gate.

### Run Monitor: DAG View

The Run Monitor renders the workflow graph as a live DAG. Each node shows:

- Its **name**, and an icon for its **type** (AI agent, human gate, script, etc.)
- Its **current status** in words, and in its color (see the legend below)
- Its **iteration** once it has run more than once
- An outline in its color while it is running, finalizing or waiting for you

Opening a run on a laptop or desktop selects the node that needs you — a waiting gate, then a
failed node, then a running one — the first time you open it; selecting a different node updates
the page's URL, so a copied link reopens the same node. On a phone the graph starts at a
readable zoom centred on that node instead of shrinking the whole graph to fit.

### Node Status Colors

| Color | Status | Meaning |
|---|---|---|
| Pine blue | Running | Node is currently executing |
| Pine blue | Finalizing | A gate is carrying out its decision |
| Teal | Completed | Node finished successfully |
| Rose red | Failed | Node encountered an unrecoverable error |
| Gold | Awaiting human | A human gate is waiting for your decision |
| Grey, with ⏸ | Paused | The run was paused while this node was running |
| Grey | Pending | Not yet started |
| Grey | Skipped | Branch not taken due to routing conditions |

### The Node Detail Panel

Click any node in the DAG to open its detail panel. On a wide screen it floats over the right of the
graph: drag its left edge to resize it, close it with ✕, and reopen it with **Details**. On a
smaller screen it opens as a bottom sheet. The panel:

- Streams logs in real time while the node is running, and shows the full log history after it completes
- Supports log-level filtering (INFO, WARN, ERROR)
- Lists files the agent wrote to `/workspace/out/` — click any artifact to download it or preview its content inline
- Surfaces gate actions (Approve/Reject and the rest) inline for a node awaiting your decision

On a wide screen, with no node selected (press Escape to clear the selection), the panel lists any
node needing attention or currently running, so you're never looking at a blank panel while
something is happening.

## Responding to Human Gates

When a run reaches a **Human Gate** node:

1. The node's status reads **awaiting human**, and the count of gates awaiting approval goes up in
   the top bar and on **Approvals** in the navigation menu.
2. Navigate to **Approvals** and click the pending item.
3. Review the gate's context, the run log summary, and any attached artifacts.
4. Click **Approve** or **Reject** (or the custom decision label shown) to resume the workflow.

See [Human Gates](human-gates) for a detailed walkthrough.

## Cancelling a Run

To cancel an in-progress run:

1. Open the **Run Monitor** for the target run.
2. Open the **⋯** menu beside the run's title, choose **Cancel run…**, and confirm with
   **Cancel run**.

Cancellation signals the Temporal workflow to stop. Running node executions are terminated; completed
node results are preserved. Cancelled runs cannot be resumed.

## Run History and Retention

All completed, failed, and cancelled runs remain visible in the **Runs** list indefinitely, with
their node results, logs, review history and pull requests.

Run artifacts are kept in object storage and are accessible via the **Artifact Browser**. By
default they are kept for as long as the run record exists. A deployment can set a retention period
(`OBJECT_STORE_ARTIFACT_RETENTION`, for example `30d`): once that long has passed since a run closed,
its stored artifacts are deleted, and each of its nodes shows **Artifacts expired on** the deletion
date in place of the file browser. A run that is still open is never touched, and the deletion
cannot be undone.
