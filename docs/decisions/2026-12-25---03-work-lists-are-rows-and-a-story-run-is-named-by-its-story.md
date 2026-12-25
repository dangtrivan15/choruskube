# Work lists are rows, and a story run is named by its Story

**Status:** current; extends [2026-12-24---02-pages-compose-shared-blocks.md](2026-12-24---02-pages-compose-shared-blocks.md), [2026-12-24---04-structure-blocks-and-the-hover-lift.md](2026-12-24---04-structure-blocks-and-the-hover-lift.md) and [2026-12-25---02-roadmap-views-share-a-title-and-a-board-keeps-a-moved-cards-state.md](2026-12-25---02-roadmap-views-share-a-title-and-a-board-keeps-a-moved-cards-state.md), and supersedes the allow-listed exception of [2026-09-27---01-status-ink-labels-and-contrast-gate.md](2026-09-27---01-status-ink-labels-and-contrast-gate.md); its note that the detail pages still show a back link is superseded by [2026-12-25---05-detail-pages-name-their-place-act-by-state-and-show-each-field-once.md](2026-12-25---05-detail-pages-name-their-place-act-by-state-and-show-each-field-once.md)

## Context

The run list was a table whose rows were `<tr role="link">` and whose sort was a header click no key reached, and it
needed a second layout on a phone. A story run is named "Story run: " and its Story's title, and the server trims a
run name to 30 characters, which leaves 18 of the title, so story runs whose titles start alike read alike. The
Approvals page titled each gate by its raw node label, split the run's name from its "View Run" link and set the wait
apart in the header, and repeated the count the top bar already shows.
A list kept its page number across a filter change, and a list that shrank under its page, such as the last gate
decided on page 2, showed "No pending approvals" with no pagination to leave by. Relative times ("5 minutes ago")
were bare text and went stale. The Approve button's foam fill gave its label 3.14:1 in light, below the 4.5:1 floor,
and it was the one entry on the status-ink allow-list.

## Decision

**1. Work lists are rows; record lists are tables.** A list of work (runs, Epics, Stories, Tasks) is a `PagedList` of
`ListRow`s: a title and one `MetaLine`, the same layout at every width. Pending gates are cards with the same title
and `MetaLine`, in the same `PagedList`. A list of records with comparable attributes (milestones, repositories,
repo groups) stays a `Table` with one header rule, and rises as one unit, never row by row. A work list's titles
need the width a table's columns take, and its sort lives on the toolbar, where a keyboard reaches it.

**2. List page layout.** Every list page's title row holds navigation and actions, and its toolbar row holds filters
and Sort. The Story and Task lists are titled "Roadmap", like the other roadmap views. Software Projects puts the
create action of its active tab on its title row. A filter or sort change returns to the first page, in the setter
itself so no request goes out for a stale page. A list that shrinks under its page moves to a page with data
(`usePageClamp`), so an empty page with no pagination never shows; pending gates' empty page reports
`totalPages: 0`, so an out-of-range page there lands on page 0.

**3. A story run is named by its Story wherever it is listed.** `RunSummary` and `PendingGateResponse` carry
`story`, additive and nullable, set for a run with a Story and no Task and null when the Story or its Epic no
longer resolves. The run list and a Task's run history title a run with `runTitle`, and a gate card names its run
with `gateRunTitle`, which reads "Run" and the short id when the run has no name. The command palette still titles a
run by its name. A gate card is titled by its node's label in words, at `h2`, and carries the raw label in
`data-node-label`. Every gate section is `h3` on every surface, and the predecessor output's Markdown renders from
`h4`. The run is the card's link, its iteration shows only from the second pass, and the wait, wherever the gate carries `waitingSince`, reads as a live relative time.

**4. Relative times tick.** `RelativeTime` reads one shared 30-second clock (`useNow`), whose interval lives only
while a caller is mounted, and titles itself with the absolute time. A date a little ahead of the clock reads
"less than a minute ago", never "in …".

**5. Row and table washes switch instantly,** because a scroll under a resting pointer must not animate. A
hover-washed row never sits on a well: dark muted ink measures 4.32:1 there. Where one must, as with `ArtifactRow`
on a gate card, its muted ink switches to foreground on hover.

**6. Approve is the iris primary.** The foam fill gave its label 3.14:1 in light, and iris is the action colour. The
allow-list of the status-ink scan is empty. Text inside a warning or error tint is never muted.

**7. The candidate editor groups by spacing and labels, not boxes.** Inside an Epic's card a Story's card would be
the same opaque surface and draw nothing. Its view switch is a `SegmentedControl`. It keeps index keys on its Epic,
Story and Task rows, because candidates carry no id.

**8. Autopilot leads with what waits on a person.** Needs attention, Awaiting you and Held come first, then Why
idle, Next up and Configuration, as `h2` sections. Its facts sit on the header's meta line, one sentence each. A
reader who needs the trust-critical Why idle finds it above the fold behind at most three lists.

**9. The Approvals page shows no count.** The top bar's chip already says how many gates wait, on every page. A
second count here repeats it on the same screen.

**10. Milestones points back with a breadcrumb.** Milestones carries a "Roadmap" link above its title, in a `nav`
named "Roadmap", instead of a back-link row. It says where the page sits rather than where to go. It is the pattern
the Epic, Story and Task detail pages are to follow; they still show a back link.

**11. The scanner rules.** `relative-time` flags a call to `formatDistanceToNow`, since a live relative time is
`RelativeTime`. `outlined-box` flags `rounded-md border` with `p-3` or `p-2`, since an outlined box is a `Card`, or a
plain group inside one. `paged-list` flags the `mt-4 flex-1 overflow-y-auto` region, since a work list composes
`PagedList`, which alone may hold it. A downstream build that scans its own tree with `findBlockCopies` now also
fails on a hand-built relative time, outlined box or list region.

## Consequences

- A new work list is `PageShell fill` plus a `PagedList` of rows, with its filters and Sort on the toolbar and its
  setters resetting the page. A new record list is a `Table` inside one rising wrapper.
- The story fields cost one lookup of Stories and one of Epics per listing, and none when no run in it is a story
  run. The roadmap graph reads a Task's recent runs once per Task, so it pays two more queries for each Task with a
  story run among them, and nothing for a Task without one, on a path that already queries per Task.
- A page that mounts `PagedList` gets the clamp without a call of its own; a table that pages by itself calls
  `usePageClamp`.
- The command palette titles a run by its name until a later pass moves it onto `runTitle`.
