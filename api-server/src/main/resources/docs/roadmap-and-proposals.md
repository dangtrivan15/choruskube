<!-- DO NOT add a # H1 heading here — the title comes from index.json and is rendered by the web UI -->

## The Roadmap Page

The **Roadmap** page organizes work as a three-level hierarchy: **Epics** contain **Stories**,
and Stories contain **Tasks**. Only a Task can be started as a workflow run — Epics and Stories
are containers whose status and progress are derived automatically from the Tasks underneath
them. This closes the loop between business intent (an Epic) and execution (a Task's workflow
run) without a separate "mark done" step at every level.

Navigate to **Roadmap** in the left sidebar to view your Epics, then drill down into a Story and
a Task to start work.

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
same way. A Task is the leaf of the hierarchy and the only thing that can be started as a
workflow run.

## Designing a Story

A Story is designed once, and each of its Tasks is then delivered against that design. Open a
Story's detail view and click **Design** to start a **Story Design** run: an agent drafts the
Story's spec and a breakdown into Tasks, a reviewer agent iterates on it, and you approve it at
**Approve Story Spec**. Approving records the spec as the Story's next version and creates the
Tasks it proposed under the Story. Existing Tasks are never edited or removed.

The Story's Spec panel shows the current version, earlier versions, and a Revisions log. A Task
that finds the spec wrong given the code as it is now sends a conflict back to the Story, and a
revision run answers it. Click **Revise** to start a revision yourself, with guidance. Every
revision goes through the same review and approval as the first design.

## Starting and Restarting a Task

Open a Task's detail view and click **Start** to launch a Task Delivery run scoped to the Epic's
Software Project. The Task moves to `in_progress` and the run appears immediately with a live
status.

**Start** is disabled, with the reason, while the Task's Story has no approved spec ("Story spec
not approved yet") or its spec is being revised ("Story spec under revision"). The run records the
spec version it planned against. Task Delivery begins with an **Analyze** step that plans the Task
against the current code and decides whether it needs a Task-level spec of its own; see
[Features](features).

Every run a Task ever launches stays visible in its **Run History** list, newest first — restarting
a Task after a failed or cancelled run does not lose the earlier attempt, it adds a new run
alongside it. **Restart** appears once the Task's most recent run has failed or been cancelled.

## Completing a Task

Once a Task's most recent run finishes successfully, click **Complete** on the Task detail view to
move it to `done`. Completion is gated on that most recent run being terminal — you cannot mark a
Task done while a run is still in progress, and there is no way to mark a Task done without ever
running it.

### Closing a Task delivered elsewhere

When a Task's work merged through pull requests made outside ChorusKube, click **Close as
delivered** on the Task detail view. List the pull request URLs, one per line, and add a note
saying where and why the work was delivered. Every pull request must be in a repository of the
Task's Software Project. The action is available while the Task is in `backlog`, or `in_progress`
once its latest run has ended.

ChorusKube starts a short **Delivery Check** run of the Task. It does no agent work: its one gate
checks that each pull request is merged into its repository's default branch, and when every one
is, the run completes and the Task moves to `done`. A Task's blockers and its Story's spec are not
checked, because this records work that already landed rather than starting any.

If a pull request is not merged, or merged into another branch, the check stops at its gate with
the reason. Merge it and approve the gate to check again, or cancel the run and close the Task
again with the right pull requests.

## Status and Progress Are Derived, Not Set

Only a Task has a status you set directly (`backlog` → `in_progress` → `done`, driven by
starting and completing it). An Epic's and a Story's status is computed every time you view them
from their descendant Tasks:

| Derived status | When it applies |
|---|---|
| `done` | Every descendant Task is `done` |
| `in_progress` | At least one descendant Task has been started |
| `backlog` | No descendant Task has been started yet (an empty Epic or Story also reads as `backlog`, never `done`) |

Alongside the status, an Epic or Story also shows a **progress** count (e.g., "2/5 tasks done").
There is no manual "mark done" or "reopen" action at the Epic or Story level — the only way to
move a parent forward is to start and complete the Tasks underneath it.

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

- **Keep Tasks atomic**: one Task = one workflow run's worth of change. Avoid Tasks that bundle
  many unrelated changes — they are harder to estimate and to review as a single run.
- **Write a clear Epic motivation**: agents read the Epic's motivation field as context when
  proposing Stories and Tasks. A well-written motivation produces better AI output than a vague
  title alone.
- **Use Task descriptions as acceptance criteria**: write what "done" looks like so both humans
  and AI agents know when a Task's run is complete.
- **Review completed Epics regularly**: once every Task under an Epic is `done`, it's a good
  signal to confirm the initiative actually shipped what was intended.
