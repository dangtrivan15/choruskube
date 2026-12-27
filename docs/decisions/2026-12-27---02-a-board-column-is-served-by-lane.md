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

**The server's lane filter is the rule.** `done` is an item whose stage is not `rolled_out`, with
at least one Task and no Task whose status is anything but `done`; an Epic's Tasks are those of
all its Stories. `backlog` and `in_progress` are that stage and not done; `rolled_out` is that
stage. `BoardLaneSpecifications` evaluates it in SQL.

`RollupCalculator` does not hold the rule; it counts the Tasks the client's `boardLane` reads
(`doneTasks == totalTasks` over `progress`). The client applies `boardLane` only to place a card
the person just moved before the server answers; a refetch shows the server's lane. Columns list
the most recently changed first (`updatedAt`, then `id` to break ties so pages never repeat or
skip a card), so a moved card stays in view after the refetch.

The copies are kept in step by tests, not by construction. `BoardLaneListTest` asserts, for
every Task status, that the server's lane equals the lane derived from the response's own
`progress`; `boardLanes.test.ts` pins `boardLane` against the same cases. A change to one
changes all three: `BoardLaneSpecifications`, `RollupCalculator.compute` and `boardLane`.

This extends the earlier decision and does not supersede it: Done is still derived, never
stored, and moving to Rolled Out is still a person's.

## Rejected

- **A stored `done` stage.** Rejected for the reasons in the earlier decision.
- **Filter on `stage` and drop finished items client-side.** A page would come back short and
  the column's total would be wrong.
- **A `done` boolean beside `stage`.** It cannot name the other three columns, so the client
  would still need the rule.
