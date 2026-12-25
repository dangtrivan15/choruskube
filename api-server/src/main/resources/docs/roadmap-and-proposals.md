<!-- DO NOT add a # H1 heading here — the title comes from index.json and is rendered by the web UI -->

## The Roadmap Page

The **Roadmap** page organizes work as a three-level hierarchy: **Epics** contain **Stories**,
and Stories contain **Tasks**. Work starts from a Story: one story run plans its Tasks, builds
them and merges them. Epics' and Stories' status and progress are derived automatically from the
Tasks underneath them. This closes the loop between business intent (an Epic) and execution (a
Story's run) without a separate "mark done" step at every level.

Open **Roadmap** from the navigation menu (☰) to view your Epics, then drill down into a Story to
start work.

## Creating an Epic

1. Click **New Epic** in the top-right corner of the Roadmap page.
2. Fill in the fields:
   - **Title** _(required)_: a concise name for the initiative (e.g., "Add user invitation flow")
   - **Description** _(required)_: what the feature does and why it matters
   - **Motivation** _(optional)_: business context, user story, or success criteria
   - **Software Project** _(required)_: the Git repository or Repository Group this Epic targets
3. Click **Create** — the Epic appears in the Roadmap list with status `backlog`.

An Epic's Software Project is inherited by every Task created under it — it cannot be changed
per-Story or per-Task, and changing it on the Epic later does not retarget Tasks that already
exist.

## Drilling Down: Stories and Tasks

Click an Epic to open its detail view, which lists its Stories. Click **New Story** to add one:

- **Title** and **Description** are the only fields — a Story doesn't carry its own Software
  Project or motivation; it inherits both conceptually from its Epic.

Click a Story to open its detail view, which lists its Tasks. Click **New Task** to add one, the
same way. A Task is the leaf of the hierarchy; it is delivered by its Story's run, never started on
its own.

## Running a Story

Open a Story's detail view and click **Start run** to start a **story run** against the Epic's
Software Project. A Story with no Tasks can run too: its plan proposes them.

- **Plan** writes a plan for the whole Story. It accounts for every open Task of the Story: it
  keeps it, or drops it with a reason. It may also propose new Tasks.
- You approve the plan at **Approve Plan**, or send it back with **redraft** and your guidance.
  Approving creates the Tasks it proposes and fixes the run's Task set; the Tasks the plan drops
  are deleted, and the gate lists them, each with its reason, before you approve.
- **Build** builds each Task on its own branch and merges it into one story branch per repository,
  then opens one pull request per repository. **Review** and **Test** check the whole Story, and
  **Final Approval** merges the pull requests. Review or Build can send the Story back to Plan,
  and every new plan passes **Approve Plan** again.

While the run is live, each Task of its set shows its state in the run (planned, started, built,
merged) on the board and on the Task's page. Each completed run records its approved plan as the
Story's next version in the Story's **Spec** panel, and the next run of the Story plans from it.

A Story has at most one live run. When its run fails or is cancelled, click **Start run** again;
the Autopilot leaves such a Story for you. A run that ends `blocked` waited on work outside the
Story, and the Autopilot starts the Story again once that work is done. Every run that worked on a
Task stays in that Task's **Run History**, newest first. See [Features](features).

## Completing a Task

A Task closes `done` when its Story's run merges it: the Task was merged into the story branch,
and the run finishes with every pull request merged. A Task the run started but left unmerged
goes back to `backlog` for the Story's next run.

A Task left `in_progress` after its latest run finished can be closed by hand: **Complete** on the
Task detail view marks it `done`, provided none of that run's pull requests is still unmerged. You
cannot mark a Task done while its run is in progress, and there is no way to mark a Task done
without a run.

### Closing a Task delivered elsewhere

When a Task's work merged through pull requests made outside ChorusKube, click **Close as
delivered** on the Task detail view. List the pull request URLs, one per line, and add a note
saying where and why the work was delivered. Every pull request must be in a repository of the
Task's Software Project. The action is available while the Task is in `backlog`, or `in_progress`
once its latest run has ended.

ChorusKube starts a short **Delivery Check** run of the Task. It does no agent work: its one gate
checks that each pull request is merged into its repository's default branch, and when every one
is, the run completes and the Task moves to `done`. A Task's blockers are not checked, because
this records work that already landed rather than starting any. A Task in a live story run's set
cannot be closed this way.

If a pull request is not merged, or merged into another branch, the check stops at its gate with
the reason. Merge it and approve the gate to check again, or cancel the run and close the Task
again with the right pull requests.

## Status and Progress Are Derived, Not Set

Only a Task has a status of its own (`backlog` → `in_progress` → `done`, driven by its Story's
run). An Epic's and a Story's status is computed every time you view them from their descendant
Tasks:

| Derived status | When it applies |
|---|---|
| `done` | Every descendant Task is `done` |
| `in_progress` | At least one descendant Task has been started |
| `backlog` | No descendant Task has been started yet (an empty Epic or Story also reads as `backlog`, never `done`) |

Alongside the status, an Epic or Story also shows a **progress** count (e.g., "2/5 tasks done").
There is no manual "mark done" or "reopen" action at the Epic or Story level — the only way to
move a parent forward is to run its Stories.

## Editing and Deleting

Only items still in `backlog` status can be edited or deleted — once any descendant Task has
left `backlog`, the Epic, Story, or Task above it is read-only to preserve the audit history of
work in progress. There is currently no way to abandon or archive an Epic, Story, or Task once
work has started short of letting every Task under it reach a terminal state. Cancelling
in-flight work is a known gap with no supported workaround today.

## Reading a spec's first screen

A spec opens with a short block you can read in under a minute, followed by one diagram of the
change. Everything below it is detail for whoever builds the work.

- **What & why**: one line on the idea behind the change.
- **Adds**: what the change adds to maintain: services, tables, config keys, endpoints and
  dependencies. "Nothing new" is a good answer.
- **Needs you**: one line per decision only a person can make, with the question, the options,
  and the default that approving accepts. When nothing is waiting on you, it reads "Nothing — my
  calls are below".
- **My calls**: choices the agent made on its own, so you can overrule one.
- **Not doing**: what is deliberately left out.

The diagram follows one legend. The colors come from the app's theme, so they follow light and
dark mode:

- A **thick, success-colored** outline marks something **added**.
- A **dashed, error-colored** outline marks something **removed**.
- A **warning-colored** outline marks something **changed**.
- Anything drawn plainly is unchanged and is there for orientation.

```mermaid
flowchart LR
  A[Webhook] --> B[Reworked API]
  B e1@==> C[New queue]
  B e2@-.-> D[Old poller]
  class C,e1 added
  class e2,D removed
  class B changed
  classDef added stroke-width:3px
  classDef removed stroke-dasharray:5 5
  classDef changed stroke-width:2px
```

Each number on the diagram has one line under it: `① <flaw> → <fix>` for a flaw the change
fixes, or the open question that bites there. A number means the same thing everywhere in the
spec: a Needs you line marked ② is about the spot marked ② on the diagram.

A pull request opens with the same kind of screen, built from the approved spec's diagram. A part
the build did differently keeps the spec's marking, and its label says "departs from spec"; the
line for its number says how and why.

## Best Practices

- **Keep Tasks atomic**: a Task lands as one squashed commit on its Story's branch. Avoid Tasks
  that bundle many unrelated changes — they are harder to estimate and to review as one commit.
- **Write a clear Epic motivation**: agents read the Epic's motivation field as context when
  proposing Stories and Tasks. A well-written motivation produces better AI output than a vague
  title alone.
- **Use Task descriptions as acceptance criteria**: write what "done" looks like so both humans
  and AI agents know when a Task is complete.
- **Review completed Epics regularly**: once every Task under an Epic is `done`, it's a good
  signal to confirm the initiative actually shipped what was intended.
