# Pages enter with a rise, and the run page leads with its run

**Status:** current; extends [2026-12-24---01-palette-e-flat-tiers-and-lively-motion.md](2026-12-24---01-palette-e-flat-tiers-and-lively-motion.md), [2026-12-24---02-pages-compose-shared-blocks.md](2026-12-24---02-pages-compose-shared-blocks.md) and [2026-12-24---05-the-frame-is-a-top-bar-over-one-sheet.md](2026-12-24---05-the-frame-is-a-top-bar-over-one-sheet.md), and supersedes the summary strip, the docked panel and the one-line run title of [2026-10-08---05-run-detail-responsive-layout.md](2026-10-08---05-run-detail-responsive-layout.md); its meta line of facts and its banner shown beside a Review button on the same node are superseded by [2026-12-27---04-the-run-page-says-each-fact-once.md](2026-12-27---04-the-run-page-says-each-fact-once.md)

## Context

The run page opened with a summary strip, a one-line title that was often the generated run name, a docked
side panel that repeated its node's label, status and iteration, and a row of buttons whose only filled one
was Cancel, with no confirm. A failed run had no way to retry from the top of the page, and a gate waiting on
a person had no way in except the node itself. The page also had no entrance: it appeared at once, and the
few motions it had lived in inline styles that reduced motion could not reach.

## Decision

**1. Page enter.** `usePageEnter` marks a page, `motion-enter` animates an element, and `enterStyle(i)`
orders it. The header comes first, then the attention item, then the first items, staggered 45ms and capped
at the sixth, each rising 10px over 320ms. A page mounted within one second of a key press is instant.
Reduced motion keeps the fade only. Every later page reuses it.

**2. Keyboard means no motion.** `lib/inputModality.ts` is the one place that says whether the last input was
the keyboard. Page enter, panel open and close, the node swap and the graph re-fit all read it.

**3. The run's title.** The title is the Story's title when the run's name is the generated one, compared
against the server's 30-character trim of that name. It takes two lines with the rest in a tooltip, and one
line on phones. When the title is the Story's, the breadcrumb's leaf names the level ("Story") instead of
repeating it.

**4. The header is the run summary.** A `MetaLine` of facts sits under the title, and there is no strip.
Phones keep the summary bar and the Run info sheet.

**5. Actions by state.**
- An awaiting-retry run's primary is Retry for its first failed node.
- A paused run's primary is Resume.
- A run waiting on a person gets Review for its first waiting gate on tablet and desktop. The button only
  selects a node, so it is rendered for every user. Phones keep the summary bar's button and add none.
- Pause, Rename and a confirmed Cancel ("Keep running" / "Cancel run") live in the ⋯ menu on every tier.
- The panel's own Retry remains only for a failed node the header does not retry.

**6. Attention at the top.** A banner names the first node needing attention, why and when. A failure reads
"{Label} failed {distance} ago" and the error's first line. A gate reads "{Label} has been waiting for
review for {distance}". The banner links to the node ("View logs" or "Review") unless the header's primary
already opens that node. It shows on tablet and desktop only. It leaves without a height animation, because
only transform and opacity animate.

**7. The node panel.** `SidePanel` floats it over the graph on the docked tier and stays resizable. The ✕
hides it and clears `?node`, a Details pill reopens it, and Escape deselects, never from a field or a
portaled popup. The graph keeps the full width: its fit and re-fit leave the panel's side clear and ease on
`--ease-drawer`, mirrored in `lib/motion.ts` and kept in sync by a test.

**8. The graph.**
- Nodes are borderless tints, with the well for neutral.
- Only the routing hub keeps a border, dashed.
- A selected node has the iris ring, offset in the canvas tone, and nodes lift on hover.
- Edge labels are 11px and plain, italic on a send-back.
- The moving dash runs only on an edge into a running or finalizing node, and reduced motion stops it.
- There is no dot grid.
- React Flow's controls are themed on the overlay tier for every graph.

**9. Blocks and rules.** `MetaLine`, `SidePanel` and `ArtifactRow` are new blocks. The block scanner gains the
`artifact-row` recipe, and the motion scanner gains `inline-motion`: an `animation:` or `transition:`
declaration or a `@keyframes` rule in a `.tsx` file, since motion belongs in `index.css` recipes where
reduced motion can reach it. The scanners' exported names and signatures (`findBlockCopies`,
`scanBlockSource`, `findMotionViolations`, `scanMotionSource`) are unchanged, and `MotionCategory` gains one
member.

**10. The status pop.** Only the run's status pill pops when its status changes. There is no colour
crossfade, because colour does not animate.

## Consequences

- A later page gets its entrance from `usePageEnter` and `motion-enter`, and its keyboard behaviour from
  `lib/inputModality.ts`, without a new motion of its own.
- The run page's `h1` is the run's title and its panel sections are `h3`. A test finds the panel's node by
  `data-label`, the raw label; the `h2` shows the formatted one.
- Cancel is two steps. A caller that cancels a run opens the ⋯ menu, chooses Cancel run and confirms.
- A banner without a height animation appears and disappears in place. Giving it one would animate layout,
  which the motion rule forbids.
- A downstream build that scans its own tree with the two scanners now also fails on inline motion and on a
  copy of the artifact-row recipe.
