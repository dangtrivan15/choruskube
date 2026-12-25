# Roadmap views share a title, and a board keeps a moved card's state

**Status:** current; extends [2026-12-24---04-structure-blocks-and-the-hover-lift.md](2026-12-24---04-structure-blocks-and-the-hover-lift.md), [2026-12-24---05-the-frame-is-a-top-bar-over-one-sheet.md](2026-12-24---05-the-frame-is-a-top-bar-over-one-sheet.md) and [2026-12-25---01-pages-enter-with-a-rise-and-the-run-page-leads-with-its-run.md](2026-12-25---01-pages-enter-with-a-rise-and-the-run-page-leads-with-its-run.md)

## Context

The Epic list and the three boards each hand-built their header. The Epic list put ten controls in one
wrapping row split by rules; each board had its own title, which repeated a control beside it, and laid its
lanes out as a flex row of squeezed columns (about 46px of card at 375px). A column's header put its count
beside a title and caption, so Done's caption pushed its cards down. A keyboard drop lost focus. When a drag
ends, the library restores focus only if focus has already left the dragged card; here the old card still
holds it then, and loses it afterwards, when the card remounts in its new lane. Rows that rise on entry would
rise again whenever a later page or a live update mounted them, because a page's enter never ended.

## Decision

**1. Roadmap views share one title.** The Epic list and the Epic, Story and Task boards are all titled
"Roadmap". The ticket type and the view are named by the controls beside the title, and any other title
repeats one of them. Filters and ordering sit on `PageHeader`'s toolbar row; navigation and actions sit on the
title row. No rule separates controls. The cost is a less specific `h1`; the controls carry the rest.

**2. The page enter settles.** `usePageEnter(settled)` turns `done` `PAGE_ENTER_SETTLE_MS` after the first
settled render, so pagination, a live row and a moved card appear in place. Without the flag (the run page) a
page never turns done. `PageShell` carries the mode, and `PageHeader.enterIndex` rises the header. A board
rises as one unit, never column by column or card by card: a card remounts on every lane change, and a column
fills the board's scroll height, so its rise would push a scrollbar in.

**3. `MetaLine` wraps clean.** The dot sits outside its fact, in the gap. The list pads a focus ring's reach
and clips only its left edge, so a dot pushed to a line start is cut and a ring there is not. Callers never
override the gap or the padding, and gate a fact that may render nothing with `cond && <X />`.

**4. `Board` owns the drag context.** It holds the `DndContext`, the sensors and a grid. Columns share a header
row through subgrid, put the count on the title's line and the caption under it, and are `h2`, since a column
is a section of the page. They keep 15rem and the board scrolls sideways inside itself on narrow screens, so
Done sits off-screen on a phone; the alternative, stacking lanes, turns a Backlog to Rolled Out drag into a long
vertical autoscroll. The page's own overflow stays zero. No attention line says at the top what waits on a
person: on wider screens the Done count already heads its column. Cards truncate inside their column, and the
cards' container has `min-w-0`, because as a grid item its min-content would otherwise size the track.

**5. A card is its own keyboard activator.** The keyboard sensor starts only on a key pressed on the card
itself, so Enter or Space on a control inside it, such as the expand button, the title link or Retry, acts on
that control. The keyboard sensor scrolls instantly, because a keyboard action never animates.

**6. A moved card keeps its state.** The `Board` holds each card's expansion across a lane change, and an
expanded card that remounts in a new lane loads its sub-list rather than showing an empty one. For 3 seconds
after a keyboard drop, the card takes focus back whenever it remounts, and only while focus has fallen to the
page, so focus lands on it in its new lane. A rollback within those 3 seconds returns focus too; a move that
fails later leaves it on the page. A card someone else moves does not take focus back, and an element that
holds focus keeps it.

**7. Board cards put their facts on `MetaLine`.** A card carries no fact its column already says (a Task card
has no status word), lists its children as plain rows without a nested fill, and says when that list fails,
with `ErrorAlert` and a Retry.

**8. Smooth scroll happens only through `scrollBehavior()`.** It folds in reduced motion and the keyboard. No
literal `behavior: "smooth"` stands in production code, and the keyboard sensor's library default, which is
smooth, is overridden.

**9. The scanner rules.** `board-dnd` flags a `DndContext` element outside `Board`, with
`ACCEPTED_DND_EXCEPTIONS` listing the one file that may hold it, and `smooth-scroll` flags a literal smooth
scroll behavior in `.ts` and `.tsx`. Both run in the unit suite.

## Consequences

- A new roadmap view composes `PageShell`, `PageHeader` with a toolbar and, for a lane view, `Board` and
  `BoardColumn`; it never opens its own drag context.
- A page that wants rows it mounts after its enter has played to appear in place passes `settled` to
  `usePageEnter`.
- A phone user reaches Done by scrolling the board sideways; flipping this is a row-flow grid below `md`.
- A board's end-to-end checks drive the keyboard move through the card itself, not its title link.
