# The board shows Done from an item's Tasks, and a person rolls it out

**Status:** current

## Context

An Epic or Story has two answers to "where is it". Its `stage` (`backlog`, `in_progress`,
`rolled_out`) is stored and moved only by a person, through `PATCH /epics|stories/{id}/stage`. Its
status is derived on every read from its Tasks by `RollupCalculator`: once every Task is done, the
status is `done`. `done` is deliberately not a stage, because done means the code is complete while
rolled out means it shipped, and only a person knows the second.

The two disagreed in plain sight. The detail pages showed the derived `done` and offered a Roll out
prompt (`RollOutPrompt`). The boards grouped by stage, so a finished Story stayed under Backlog or
In Progress with nothing to say it was finished. Starting a run on such a Story looked like any
other start, though there was nothing left in it to plan.

## Decision

**The Epic and Story boards have a Done column, between In Progress and Rolled Out, read from the
item's Tasks.** An item whose Tasks are all done (and which has at least one) and whose stage is not
`rolled_out` shows there, whatever its stored stage. `readyToRollOut` in `web-ui/src/lib/boardLanes.ts`
is the one client-side definition, used by the boards, the detail pages' prompt and the Start dialog.
It matches `RollupCalculator`. Nothing writes a stage on the item's behalf.

**Done takes no drops, and a Done card goes only to Rolled Out.** Dropping it on Rolled Out sends the
usual stage write. Dropping it on Backlog or In Progress is refused with a message: the stored stage
would change while the card stayed in Done, so the move would look as if it did nothing. A
rolled-out item whose Tasks are all done can still be dragged back. It then sits in Done, which is
where a finished item that has not shipped belongs.

**Start on a Story whose Tasks are all done asks first.** The dialog says the Story is finished and
offers Roll out (when it is not rolled out yet) before "Start a new run anyway". The server's start
path is unchanged.

## Rejected

- **Move the item to Rolled Out automatically when its last Task merges.** Merged is not shipped
  wherever merging does not deploy, and it would make the platform the owner of a stage that is a
  person's statement.
- **A done badge on the card, with no column.** The Story would still sit under In Progress, which
  is the disagreement this removes.
- **A stored `done` stage.** Done is a fact derived from the Tasks. Storing it duplicates the rollup
  and goes stale the moment a run adds a Task.
- **Refuse a manual Start on a finished Story, as the Autopilot does.** Extending a finished Story
  with a new run is a legitimate use. The Autopilot skips such a Story because nothing in it waits
  to be built, not because a run on it is wrong.
