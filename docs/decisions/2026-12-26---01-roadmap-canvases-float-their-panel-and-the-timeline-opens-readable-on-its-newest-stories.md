# Roadmap canvases float their panel, and the timeline opens readable on its newest Stories

**Status:** current; extends [2026-10-08---05-run-detail-responsive-layout.md](2026-10-08---05-run-detail-responsive-layout.md), [2026-12-25---01-pages-enter-with-a-rise-and-the-run-page-leads-with-its-run.md](2026-12-25---01-pages-enter-with-a-rise-and-the-run-page-leads-with-its-run.md), [2026-12-25---02-roadmap-views-share-a-title-and-a-board-keeps-a-moved-cards-state.md](2026-12-25---02-roadmap-views-share-a-title-and-a-board-keeps-a-moved-cards-state.md) and [2026-12-25---05-detail-pages-name-their-place-act-by-state-and-show-each-field-once.md](2026-12-25---05-detail-pages-name-their-place-act-by-state-and-show-each-field-once.md), and supersedes the `borderSoft` recipe key of [2026-09-27---01-status-ink-labels-and-contrast-gate.md](2026-09-27---01-status-ink-labels-and-contrast-gate.md); its newest-lane clearance of the zoom controls does not hold for a lane taller than the clear area, per [2026-12-27---03-timeline-lanes-stack-their-stories-in-rows.md](2026-12-27---03-timeline-lanes-stack-their-stories-in-rows.md)

## Context

The graph page was titled "{Epic} — Graph" and the timeline "Roadmap — Timeline", each beside view controls that
already named the view, and each had a "Back to ..." link. Both showed a picked item in an inline 360px column with
a rule on its left, from 768px up and only once something was picked. Any graph that failed to load read "Epic not
found" in a muted line with no heading. The graph, the timeline and a run's candidate graph each fitted with React
Flow's own fit, which could zoom to 200%, and each drew a dot grid. The graph's legend floated over the canvas's
top-right corner. Graph nodes were 160px wide with 10px chips, and a picked node never showed a ring, because the
graph built its nodes without `selected`. Timeline tiles marked risk with a translucent ring and showed two tooltips
at once, a native `title` and a Tooltip. The timeline placed each Story by when it was created, but nothing on the
canvas said so, and an Epic's Milestone, which the timeline response carries, was shown nowhere. The timeline opened
on a fit of the whole roadmap, its time scale 2,400px wide, so on a desktop its text rendered well below its set
size.

## Decision

**1. The graph is titled as a roadmap view.** Its `h1` is "Roadmap", as on the list, the boards and the timeline, so
[2026-12-25---02-roadmap-views-share-a-title-and-a-board-keeps-a-moved-cards-state.md](2026-12-25---02-roadmap-views-share-a-title-and-a-board-keeps-a-moved-cards-state.md)'s
shared title holds for the Graph action too. The view controls sit beside it, and the trail above reads Roadmap ›
the Epic, whose crumb links to the Epic's page. An Epic's own title beside those controls would collapse on a tablet
with the navigation pinned. There is no meta line: an Epic's progress is in its panel, and what is blocked is the
panel's list. The timeline is titled "Roadmap" with no trail, because a "Roadmap" crumb over a "Roadmap" title says
nothing; its List segment is the way back. A missing Epic is an `h1` "Epic not found" under the Roadmap crumb, and
a failed load is an `h1` "Epic" with the error and Retry. A 404 reads as not found. The page is keyed by its Epic,
so another Epic's graph starts with its own collapse defaults and no carried selection.

**2. Roadmap canvases float the run page's panel.** Both pages use `SidePanel`: from 1024px it floats over the
canvas, and below that it is the bottom sheet. It is not resizable here. On the floating tier it is open on load
with what needs attention, each entry a way in:
- the graph lists its blocked Stories and Tasks, leaving out a Task whose Story is blocked, since its block comes
  from the Story. A Story with more than eight Tasks starts collapsed unless it holds a listed Task, so every entry
  has a node on load;
- the timeline lists the roadmap's blocked Stories and its stalled Epics and Stories, each list newest first.

A list shows ten at most and says how many more. On the floating tier ✕ hides the panel and clears the selection, a
Details pill brings it back, and Escape deselects but keeps the panel, never from a field or a portaled popup. There
a keyboard pick moves focus to the item's title, and a keyboard close moves it to the pill. Below 1024px a pick
opens the sheet, and dismissing it clears the selection. Each canvas's fit leaves the open panel's side clear: its
330px, its 14px inset and 14px more. A pick while the panel is open therefore never moves the graph, and opening or
closing it refits the graph beside it until the person pans or zooms, or a reveal moves the view.

**3. The item panel reads like a small detail page.** The graph's panel holds, in order: the level with its icon,
the title as `h2`, a meta line of state, a field list, what blocks it (a Story's or Task's blockers with their
editor, then the blocking chain when it is blocked), other Epics, the description as body text, a Task's runs, and
a link to the item's own page ("Open the Epic", "Open the Story", "Open the Task").
- The meta line holds the stage (Epic, Story) or status (Task), Blocked, a Task's story-run state, and an Epic's or
  Story's tasks done.
- The field list holds the priority on every level, and the target date (Epic, Story) and Milestone (Epic), each
  only when set. The fields are read-only, since the item's page is where they are set; the dependency editors stay.
- Its pickers name what they picked: each `Select` is given `items`, so its trigger shows the item's label, not its
  id.

The timeline's panel is shorter, with no description, dependency editor, other Epics or runs: the level with its
icon, the title as `h2`, a meta line, the priority when set, and a link to the item's page. A Story's opens with an
inline trail to its Epic's page, and a blocked Story's shows its blocking chain. The meta line ends with when the
item was created. An Epic's panel names its Milestone when it has one, and lists its blocked and stalled Stories,
newest first.

**4. Roadmap tiles.** Graph nodes are 176×80 in three fixed rows: the level icon, title and collapse toggle; the
status and child count; then priority and Blocked. ELK lays the graph out at that size. Every graph node but the
external node, and every lane header and Story tile on the timeline, is a tint in its status tone, or the well for a
neutral or paused one, with a 1px edge in that tone, because a tint or the well alone barely separates from the
canvas. The tone recipes therefore no longer carry `borderSoft`, the 60% edge for pairing with a tint, which nothing
reads. This departs from the run graph, whose nodes are borderless tints but for its routing hub. A selected graph
node, or a focused lane header or Story tile, has the iris ring, offset in the sheet's tone; a selected item inside
a collapsed branch passes its ring to the nearest node still shown. Graph nodes, lane headers and Story tiles lift
on hover; the external node has neither the ring nor the lift. Blocked is the compact `ReadinessBadge`, and nothing
on a roadmap tile is set below 11px. The external node is the emphasis tint with a dashed edge in that tone, because
the dash says the item lives in another Epic; it links to that Epic's graph. On the timeline an Epic's lane header
is 240px wide and a Story's tile 176px, each the title over a row of badges. Risk is the Blocked and Stalled badges
and `data-risk`, with no risk ring, and the Tooltip is a timeline tile's one preview: neither the tile nor its
badges carries a native `title`. The external node, which has no Tooltip, keeps its link's `title`.

**5. No canvas draws a dot grid, and no roadmap fit zooms past 100%.** The graph uses the run page's viewport
controller. It fits the whole graph beside the panel, at no less than 25% and no more than 100%, and its zoom
control's fit is capped at 100% too. On a phone, a graph that would fit below 70% starts at a readable 90% on its
first blocked item, the first the floating panel lists, or else on the top of the tree. On a tablet or desktop React
Flow's own pan for a focused node, which counts a node under the panel as shown, is off: any focus that is not a
click's own brings the node clear of the panel at the current zoom. A run's candidate graph caps its fit and its
zoom control's fit at 100%.

The timeline, on a tablet or desktop:
- It fits the whole roadmap only when that reads at 70% or more, the run graph's phone floor, at up to 100%.
  Otherwise it opens at 100% on its newest Stories. When the roadmap is wider than the space beside the panel, its
  right end sits 24px left of the space kept clear for the panel, but never with the newest Story's start under the
  pinned Epic names. It scrolls down only as far as the newest Story's lane needs.
- Each Epic's name stays pinned at the pane's left edge once the view passes the roadmap's start. The date axis, on
  an opaque band, stays pinned at the top once the view scrolls below it.
- The zoom controls lie flat at the bottom-left; the newest Story's lane at the opening, and a revealed item, keep
  24px clear of them.
- Fit View returns to the opening. The view stays the opening until the person pans or zooms, an item is picked or
  arrived at, or a reveal moves it. While it is, showing or hiding the panel re-applies the opening beside it, and
  so does the pane settling at a new size, as when the navigation is pinned. Once it is not, ✕, the Details pill and
  a resize leave the view where it is, until Fit View makes it the opening again. Zooming out still reaches an
  overview, down to 10%.
- A picked Story's start is centred at 100% in the space left of the panel, and its row at the pane's middle, but
  never under the pinned names. A picked Epic steps its row into view and keeps the view's x, unless its name would
  pass under the panel.
- Any focus that is not a click's own, from a key, a script or assistive technology, brings the tile or name into
  the clear area at the current zoom; a tile wider than that area keeps its start in view. A lane header's or Story
  tile's own button is its one tab stop.

On a phone the timeline starts at 90% at the top-left, with the lanes' names and the axis in view and nothing
pinned, and its zoom control keeps React Flow's own fit, capped at 100%.

**6. The timeline's x is when a Story was created, and says so.** A "Created" caption heads an axis of UTC ticks,
so a tick never moves with the reader's time zone. The ticks are weekly, on Mondays, across up to 62 days; monthly
up to three years, naming the year on the first tick and wherever it changes; and yearly beyond that. There are
twelve at most. A Story's panel says when it was created, and an Epic's names its Milestone when it has one.

**7. Viewport motion.** The graph's refit beside the panel, and each move made through `viewportMotion()` (the
graph's reveal, and the timeline's pick, reveal, Fit View and refit beside the panel), ease on `--ease-drawer` over
320ms. Each is instant from the keyboard or with reduced motion, and a refit is instant when the window crosses the
1024px breakpoint. The timeline's opening is instant, before its first paint, and so is its re-application after a
resize. The timeline moves its own view only for its opening, a pick or an arrival with one, a reveal, Fit View,
and, while the view is still the opening, a change of the panel's inset or of the pane's size. A live update never
moves it.

**8. The legend sits on the sheet above the canvas.** It is a plain wrapping row between the header and the canvas,
never over a node or under the panel, with its four edge swatches unchanged. The graph page rises in three steps,
the header, the legend and then the canvas, and the timeline in two.

**9. The scanner rules.** `dot-grid` flags a `<Background` element on a `.tsx` line that is not a comment.
`uncapped-fit` flags, in `.ts` and `.tsx`, a `fitViewOptions={{…}}` or `fitView({…})` options object that names no
`maxZoom`. It reads the object only up to its first `}`, so a nested literal before `maxZoom` reads as uncapped; an
object padding therefore goes through `flowFitPadding`. Both run in the unit suite's whole-tree scan. A downstream
build that scans its own tree with `findBlockCopies` now also fails on a dot grid or an uncapped fit.

## Why not the alternatives

Titling the graph by its Epic, with its progress and what is blocked on a meta line, names what is drawn, but that
title collapses beside the view controls on a tablet with the navigation pinned, and moving the controls under it
breaks the rule that navigation sits on the title row. A panel that slides in on the first pick leaves the whole
canvas to the graph, but the fit then moves on that pick, and what is blocked takes a search. A legend over the
canvas sits on the tree's top row or under the panel, and one behind a Key button hides the only key to the edge
styles, which [2026-09-21---02-roadmap-edge-style-registry.md](2026-09-21---02-roadmap-edge-style-registry.md)
keeps on purpose. Marking each Milestone's target date on the axis needs a second request, since the timeline
response names a Milestone without its date, and can stretch the axis past the newest Story. A fit of the whole
roadmap trades reading for overview: on a long roadmap it lands below the readable floor.

## What stays open

- Stories are placed by when they were created, not when they are due: the timeline response carries no target
  date.
- The run graph's zoom control passes no fit options, so its fit can still zoom to that canvas's 200%, and
  `uncapped-fit` does not see a fit or a control that passes no options object.
- The graph's selection is held in memory, not the URL, so a reload shows the panel's list again.

## Consequences

- A new roadmap canvas takes `SidePanel` with `reopen`, lists what needs attention with `RoadmapPanelShortcuts`,
  fits through `flowFitPadding` with `maxZoom: 1`, brings a focused item clear of the panel with `revealViewport`,
  and makes any view move in script through `viewportMotion()` or the run page's viewport controller.
- The graph and the timeline each set `data-viewport-ready` once their first view is in place, and their end-to-end
  page objects wait on it.
- Where the timeline opens on its newest Stories, no scroll reaches an older node, so an end-to-end check that needs
  one focuses it first and waits for the reveal.
