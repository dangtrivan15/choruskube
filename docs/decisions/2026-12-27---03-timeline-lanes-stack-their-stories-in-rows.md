# Timeline lanes stack their Stories in rows, and a very tall newest lane opens on its newest Story

**Status:** current; supersedes part of [2026-12-26---01-roadmap-canvases-float-their-panel-and-the-timeline-opens-readable-on-its-newest-stories.md](2026-12-26---01-roadmap-canvases-float-their-panel-and-the-timeline-opens-readable-on-its-newest-stories.md)

## Context

A lane was one row, so two Stories created close together overlapped on the shared time axis. The earlier entry
promised that the newest Story's lane at the opening keeps 24px clear of the zoom controls, which held while a lane was
one tile tall.

## Decision

**1. A lane's Stories stack into rows.** Stories sort by creation time, and each goes into the first row whose last tile
ends at least 8px before it, so no two tiles overlap and a lane has only as many rows as its densest instant needs. The
lane grows by one row height for each further row, and the lanes below move down.

**2. A very tall newest lane opens on its newest Story.** When the newest lane fits the clear area, the opening keeps
its bottom edge 24px above the zoom controls, as before. When it is taller than the clear area, it opens with its newest
Story in view, below the pinned axis band and 24px clear of it, and the lane's bottom edge passes under the zoom
controls. The newest Story's tile always stays in view.

## Consequences

- A roadmap whose Stories were created in the same minute has tall lanes, so the opening shows fewer lanes.
- The 24px clearance of the earlier entry now applies to a lane that fits, not to every lane.
