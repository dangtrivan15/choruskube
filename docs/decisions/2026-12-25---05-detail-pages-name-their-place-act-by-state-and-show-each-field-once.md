# Detail pages name their place, act by state and show each field once

**Status:** current; extends [2026-12-24---02-pages-compose-shared-blocks.md](2026-12-24---02-pages-compose-shared-blocks.md), [2026-12-25---01-pages-enter-with-a-rise-and-the-run-page-leads-with-its-run.md](2026-12-25---01-pages-enter-with-a-rise-and-the-run-page-leads-with-its-run.md) and [2026-12-25---03-work-lists-are-rows-and-a-story-run-is-named-by-its-story.md](2026-12-25---03-work-lists-are-rows-and-a-story-run-is-named-by-its-story.md), and supersedes the title width beside actions of [2026-12-24---05-the-frame-is-a-top-bar-over-one-sheet.md](2026-12-24---05-the-frame-is-a-top-bar-over-one-sheet.md)

## Context

The Epic, Story and Task pages each opened with a "Back to ..." link that named no place. Its header was a fragment of hand-built pills, and its actions sat in the
middle of the page: Roll out after the description, then Edit and Delete, then a Story's Start run. A Story that could
not start said why only to an operator, in a tooltip beside a disabled button. An operator saw priority, target date and
milestone twice, once as an outlined pill and once as the control that sets it. Descriptions and a Story's spec were 12px
text in a scrolling well, and a Markdown `#` inside one rendered as a second `h2` under its section's `h2`. A Task's run
history showed only its first 20 runs, with a raw status. A page for a missing or failed item showed a skeleton for ever,
and state set on one Epic carried onto the next when a dependency row linked to it.

## Decision

**1. A detail page names its place.** A "Roadmap" trail sits above the title and lists the item's ancestors, never the
item itself: Roadmap on an Epic, Roadmap > Epic on a Story, Roadmap > Epic > Story on a Task. Naming every ancestor means
a Task reached from a run or a search still says which Epic it serves. Each page reads the parents it names with the
queries the drill-down already made, so they are usually cached, and shows the Roadmap crumb alone until they load. The
Story page names the Story's own Epic, not the route's. The trail is `RoadmapBreadcrumb`, the run page's trail with its
level icons and tooltips. Its Roadmap crumb never shrinks, so a long trail truncates its titles before the way back.
This replaces the "Back to ..." links.

**2. One action by state.** The title row holds the one move the item's state calls for, and ⋯ holds the rest.
- Roll out, once every Task is done and the item is not rolled out.
- Start run, on a Story with no live run. Beside Roll out it is the outline action, so a finished Story's Start still
  offers Roll out first.
- Complete, on a Task whose run completed.
- ⋯ holds Edit, Delete and, on a Task, Close as delivered.

A control that cannot act is not shown, and a menu with nothing in it is not rendered. No primary is disabled at rest,
except a blocked Story's Start, which stays, disabled, and is described by the line at the top that names what blocks
it. Roll out is disabled only while its own request is in flight. A live story run's way in is its line at the top, not a
second button. The ⋯ trigger is 44px wide below `md`.

**3. Attention at the top.** A Story says above its fields that a story run is in progress, what blocks it, or that its
last run ended blocked. Start is described by the blocked line and has no tooltip of its own. Everyone sees why a Story
cannot start, not only those who can start it, and a blocker's long title wraps rather than overflows. A Task's blocked
state is not shown, and neither is an Epic's: a Task's blocking chain does not cascade from its Story, while list rows
do, so the page would disagree with the list it came from.

**4. State on the meta line, fields in one list.** The meta line holds the level, the stage (Epic, Story) or status
(Task), the progress (Epic, Story) or run state (a Task in a story run), and when the item was created. A `PropertyList`
under it holds the item's own fields: priority, target date, milestone, project and repositories on an Epic; priority and
target date on a Story; priority and project on a Task. No fact appears twice. For an operator a field's value is its
control, labelled by the field, and a pill-valued picker shows the same pill a viewer sees; a viewer sees the pill or
plain text. Pills and chips carry no outline, so a project is a name beside its icon. The owner picked this over putting
the controls on the meta line, because a control there breaks the line's 12px muted type and the 3:1 edge of an input, and
a target date would need a popover the kit does not have.

**5. Section order and text.** What an item is comes first, then what is in it, then what it depends on or records:
Description, Motivation, Stories, Dependencies on an Epic; Description, Tasks, Spec on a Story; Description, Run history
on a Task. The work an operator acts on comes before the reference, and a long spec no longer pushes the Tasks below the
fold. Descriptions, motivation and the spec read as page text, in full: `MarkdownViewer variant="body"` has body size, no
well and no height cap, and the page scrolls. Its Markdown starts at `h3` under the section's `h2`.

**6. A detail page is keyed by its route id.** Nothing set on one item survives onto the next. Its loading, error and
not-found states share one shell. An error shows an `h1` and Retry, and a missing item says it was not found under an
`h1`. Neither is ever an endless skeleton. A Story's spec retries its own failed reads.

**7. A page title breaks a word that cannot fit beside the page's actions.** `PageHeader`'s title always takes `min-w-0`
and `wrap-anywhere`. That changes only its minimum width, so a short title still wraps at its spaces, and an unbreakable
branch-like title shares the row with ⋯ instead of pushing it off the page. This supersedes the rule that beside actions
the title keeps its longest word's width, and the actions group is hidden when it has no children.

**8. A Task's run history is rows** of the run's title and a meta line, with the status in words and no project, since
every run of a Task shares it, and it pages with the server.

**9. A Milestone's progress track means not started.** The bar draws no segment for work not started, so a Milestone
with nothing started reads empty. Two edges measure under 3:1 on the track: the light "done" fill at about 2.77:1 and the
dark "in progress" fill at about 2.53:1. This is accepted. Every segment edge already sat at or below 3.06:1
(1.28 to 1.89 in light, 1.62 to 3.06 in dark), the change raises each edge it touches, and the bar is
always read beside its N/M count, which carries the number. The status tokens are not retuned.

**10. The scanner rules** `outlined-pill` (`rounded-full border px-2`) and `outlined-chip`
(`rounded-md border bg-muted/40`) fail the whole-tree scan of `block-hygiene.ts`. A pill is a `Pill` or `Badge`, and a
project is a `SoftwareProjectFact`; neither carries an outline. `Badge`'s transparent border and a graph handle's border
do not match. A downstream build that scans its own tree with `findBlockCopies` now also fails on an outlined pill or
chip.

**11. Each page starts at the top.** `<main>` is the scroll container, so the window's scroll restoration never reaches
it. `AppLayout` scrolls it to the top when the pathname changes, and a change to the query string alone keeps the
position, as the run page's `?node=` does. A detail page opened from a scrolled list no longer starts part-way down.

## Why not the alternatives

The fields could sit on the meta line as the facts themselves, the trail could name only the parent, and a long
description could be capped with a "Show all". The first costs the line its type and needs a date popover, the second
leaves a Task reached from elsewhere unable to say which Epic it serves, and the third needs a measured disclosure with
height motion to save a screen of scroll. The owner chose the list under the header, the full trail and the full-length
text.
