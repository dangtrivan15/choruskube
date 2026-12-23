# A plan approval names the outside work that waits on a Task it deletes, and deletes that wait only once confirmed

**Status:** current

## Context

Approving a story plan deletes the Tasks the plan leaves out, and each deletion takes the Task's dependency edges with
it ([2026-12-19---02](2026-12-19---02-plan-approval-deletes-left-out-tasks.md)). One of those edges can hold back work
outside the Story: a Task of another Story, another Story, or an Epic waits on the deleted Task. Deleting the edge
ends that wait. Nothing on the gate said so, so the other Story's plan changed unseen, and once nothing else held it
back the Autopilot could start it before the work it waited for existed.

## Decision

**A deletion still takes all of its Task's edges.** Nothing is re-pointed and no deletion is refused.

**The gate names the outside waits.** Each entry of `storyTaskDeletions` carries `waiting`:
`[{dependencyId, type, id, title, parentType, parentId, parentTitle}]`, one per edge on which the deleted Task blocks
a Task outside its Story, a Story other than its own, or an Epic. The parent is the Story a Task sits in or the Epic a
Story sits in, and is null for an Epic. Edges on which the deleted Task waits, and edges inside its Story, are not
listed: deleting them holds nothing outside back. An edge whose blocked item no longer exists is not listed either.

**Approving asks first when anything waits.** The approve button opens a dialog naming each Task and the work that
waits on it. Confirming sends the approval; cancelling sends nothing. A plan approval with no outside waits is sent at
once.

**The approval stores what the person confirmed.** A plan approval carries `confirmedWaits`, the dependency ids the
dialog showed. The click keeps only those that are waits of the Tasks it lists, and stores them on the approval
(`gate_stamp.story_task_waits`) next to the Task list. A held approval applied later reads both from there.

**The seed deletes a listed Task only when every outside wait on it was confirmed.** It reads the waits again under
the Task's lock with the same rules as the gate. A Task with a wait the approval did not confirm stays, with its edges,
and the gate's note names it and what waits on it. That covers a wait added after the page loaded or after the click,
an approval sent without `confirmedWaits` (an older client), and an approval stored before the column existed.

The Task list itself stays computed at the click, as
[2026-12-19---02](2026-12-19---02-plan-approval-deletes-left-out-tasks.md) decided. That entry rejected the client
sending the Task ids it displayed; a confirmation is different, because only the client knows what the person
confirmed, and a held approval no longer needs a new click, since the confirmation is stored with it.

## Supersedes

From [2026-12-19---02](2026-12-19---02-plan-approval-deletes-left-out-tasks.md), its rule that every listed Task still
deletable at the seed is deleted: a Task with an unconfirmed outside wait now stays.

## Consequences

- **A kept Task stays in `backlog`, outside the run's set.** The Story's next run plans it again, and the person can
  remove the wait or keep the Task.
- **An edge created while the seed runs, between its read of the waits and the delete, goes unseen.** Creating an edge
  does not lock its Tasks, and the window is the seed's own transaction.

## Rejected alternatives

- **Re-pointing the wait to the deleted Task's Story.** It silently rewrites another Story's plan: that Story would
  then wait on a whole Story nobody chose.
- **Refusing to delete until the edge is removed.** The person makes the same explicit decision, with an extra trip to
  the roadmap and back to the gate.
- **Listing the waits without a confirmation.** A list under a Task is easy to miss before a click that cannot be
  undone.
- **Leaving it as it was.** The other Story's wait vanished unseen, and the Autopilot could start that Story early.
