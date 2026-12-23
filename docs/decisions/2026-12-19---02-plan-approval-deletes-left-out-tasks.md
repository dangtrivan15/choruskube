# Approving a story plan deletes the Tasks the plan leaves out

**Status:** current; its rule that every listed Task still deletable at the seed is deleted is superseded by
[2026-12-23---03](2026-12-23---03-a-plan-approval-confirms-the-outside-waits-it-deletes.md)

## Context

A story run's plan accounts for every open Task of its Story: it keeps it, or leaves it out
([2026-12-19---01](2026-12-19---01-story-runs.md)). A Task the plan leaves out cannot simply stay in `backlog`. The
Story's next run would find it and plan it again, and the Autopilot would keep treating the Story as one with work
waiting.

[2026-11-01---01](2026-11-01---01-design-per-story-deliver-per-task.md) held that a design approval never edits or
removes an existing Task: a mismatch between one and the design was a caveat for the person approving it.

## Decision

### What is deleted

Approving the plan deletes each Task of the run's Story that is:

- **open:** a `done` Task is never deleted;
- **not merged in this run:** merged work is never dropped, and a plan that drops a merged Task is refused;
- **not kept by the plan;**
- **without a live run of its own:** deleting a Task leaves its runs without it, so a Task with a live run is never
  deleted.

A Task the plan names in neither `keep` nor `drop` of its `story_tasks.json` is deleted too, with the reason
`not mentioned by the plan`.

### What the person sees, and what the click stores

- **The gate shows the list before anyone approves.** While the gate awaits a person, the pending gate and the gate's
  node execution carry `storyTaskDeletions`: `[{taskId, title, reason}]`, with the plan's reason or
  `not mentioned by the plan`. It is null while the plan is invalid, as approving it is then refused anyway.
- **The gate also shows what approving would leave waiting.** Under the same condition the gate views carry
  `storyTaskBlockers`: `[{taskId, title, blockingType, blockingId, blockingTitle}]`, the outside blockers of the set
  the approval would leave, and of the Story and its Epic (`taskId` null). That set is the run's rows the approval does
  not delete, plus each kept Task that would join, as only a `backlog` Task does; the list and the seed read the same
  rules. An approval with any blocker ends the run `blocked` and still deletes the listed Tasks, so the person sees
  that before the click. Dependencies a person adds by editing the proposal are not counted.
- **The click stores the list it approved.** It computes the same list from the state at the click and stores its Task
  ids on the approval (`gate_stamp.story_task_deletions`). The seed deletes no Task that is not on it.
- **An approval with no stored list deletes nothing.**
- **A page showing the list must keep it current.** The stored list is computed at the click, so it differs from what
  the page showed if a Task of the Story changed after the page loaded. The page narrows that gap only by refetching the
  list whenever it can change: on roadmap events, and on run events of the Story's Tasks, since a Task's own run
  starting or ending moves the Task off or onto the list.

### When

The deletions run at the finalize's write step, after the roadmap write, in the one transaction that seeds the run's
Task set. [2026-12-19---01](2026-12-19---01-story-runs.md) says why that transaction is not the write's own.

- **Only listed Tasks that are still deletable are deleted.** Each is re-read under its lock, and one that has since
  closed, left the Story, merged in this run or got a live run of its own stays. A Task created after the click was
  never listed, so it stays too.
- **A stopped roadmap write applies nothing of the plan,** deletions included: the plan's deletions can rest on Tasks
  the write never created.
- **A failed seed deletes nothing,** as its transaction rolls back whole, and a retry after the step's claim deletes
  nothing again.
- **A `blocked` approval keeps its deletions.** The seed runs before the completion that records `blocked`. The
  approval says the plan's scope is right; `blocked` says only that the run cannot proceed yet.

### Each deletion

- records the audit event `TASK_DELETED` with the Task's fields, as a person's delete does;
- removes the Task's dependency edges, which no foreign key cascades;
- publishes the roadmap change, and for a Task already in the set, its row's removal;
- is named in the gate's note, with its reason.

The reasons stay with the plan: Plan's prompt has it list the dropped Tasks in `plan.md` with their reasons, for the
person approving, and `story_tasks.json` carries each reason to the gate view and the note.

### A deleted Task's open issue is closed

A done Task's linked GitHub issue closes through `CloseTaskIssueWorkflow`: the run's Worker closes it, then a record
step marks the Task's linkage closed. A deleted Task's linkage goes with it. So the seed captures each open linkage,
its repo and issue number, in the same transaction before the delete, and after commit starts the close from those
values with `skipRecord`. The workflow then ends after the Worker's close instead of failing on a record step that
could only answer 404. As for a done Task, a start that fails is logged and not retried.

## Supersedes

From [2026-11-01---01](2026-11-01---01-design-per-story-deliver-per-task.md), its rule that existing Tasks are never
edited or removed, for a Task an approved story plan leaves out only.

## Consequences

- **An approval deletes more than a person can.** A person's delete takes only a `backlog` Task. An approval also
  deletes an open Task that this run or an earlier one left `in_progress`, when the plan leaves it out.
- **A deleted Task is gone.** The audit row keeps its fields, its past runs keep their history without it, and its
  open issue is closed on GitHub with nothing recorded in ChorusKube.

## Rejected alternatives

- **Keeping a left-out Task in `backlog`, outside the run.** The Story's next run would pick it up again.
- **A new "dropped" status.** It would ripple through every board, filter and rollup that reads a Task's status.
- **Recomputing the list at the seed and sparing only Tasks created after the click.** A Task the gate hid because it
  had a live run of its own would be deleted unseen if that run ended before the seed. Also sparing Tasks whose own run
  was live at or after the click patches that case, but it keeps two stand-ins for what the person saw, and neither
  covers a change between page load and click.
- **The client sending the ids it displayed.** It is exact, but it changes the decision API, and an approval applied
  again later without a new click would have no list to send.
