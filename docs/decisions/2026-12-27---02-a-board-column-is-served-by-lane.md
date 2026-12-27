# A board column is served by lane, so it can page

**Status:** current

## Context

[The board shows Done from an item's Tasks](2026-12-23---02-the-board-shows-done-from-tasks-and-a-person-rolls-it-out.md)
put the lane rule in the web UI: it fetched every Epic or Story, then grouped them with
`boardLane`. A column can only page from the server if the server can say which items belong to
it, and the server knew only the stored `stage`. A `stage` filter cannot ask for Done, which is
never stored, and it would return a finished item under its stored stage.

## Decision

**`GET /api/v1/epics` and `GET /api/v1/stories` take `lane`: `backlog`, `in_progress`, `done` or
`rolled_out`.** It combines with every other filter, and an unknown value answers 400. `stage` on
Stories keeps its meaning.

**The server applies the same rule the board did.** `done` is an item whose stage is not
`rolled_out`, with at least one Task and no Task whose status is anything but `done`; an Epic's
Tasks are those of all its Stories. `backlog` and `in_progress` are that stage and not done;
`rolled_out` is that stage. This is `doneTasks == totalTasks` over `progress`, evaluated in SQL
by `BoardLaneSpecifications`, so the filter and the counts on each card cannot disagree. The rule
stays in two places, that class and `RollupCalculator`, and they change together.

The client applies the same rule only to place a card the person just moved before the server
answers (`boardLane`); the server's lane is what a refetch shows. Columns list the most recently
changed first (`updatedAt`, newest first), so a moved card stays in view after the refetch.

This extends the earlier decision and does not supersede it: Done is still derived, never
stored, and moving to Rolled Out is still a person's.

## Rejected

- **A stored `done` stage.** Rejected for the reasons in the earlier decision.
- **Filter on `stage` and drop finished items client-side.** A page would come back short and
  the column's total would be wrong.
- **A `done` boolean beside `stage`.** It cannot name the other three columns, so the client
  would still need the rule.
