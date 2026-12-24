# Controls are shared blocks, and emphasis is a mark token rather than a status tone

**Status:** current; extends [2026-12-24---02-pages-compose-shared-blocks.md](2026-12-24---02-pages-compose-shared-blocks.md)

## Context

The shared-block rule applies to controls too. Pages hand-built their own pills, segmented toggles, tab strips,
labels and checkboxes, each with its own focus ring, so one control looked and behaved differently from page to
page. Four call sites also needed a mark that says "read this" without being a state.

## Decision

**1. The control blocks.** A page chooses the words; a block renders.
- `Pill` and the `Badge` sizes, for status and count chips.
- `SegmentedControl` and `ToggleChip`, for a single-choice track and a pressed or unpressed chip.
- `Tabs`, `TabsList`, `TabsTrigger` and `TabsContent`, built on the Base UI tab primitives, so a tab strip has the
  `tab` role, arrow-key movement and a tab panel.
- `Label`, `Field` and `Checkbox`. `Field` links its label to its control through `htmlFor`. It renders the hint
  with id `fieldHintId(htmlFor)`, and the caller sets `aria-describedby={fieldHintId(id)}` on its control, because
  for the Select wrappers Field's child is not the control.

**2. Navigation shares the segment recipe but keeps `aria-current`.** A route switch is not a toggle group, so it
reuses `segmentVariants` for its look and stays a set of links marked with `aria-current`.

**3. `Checkbox` is native.** It wraps a real `<input type="checkbox">` and draws the box and tick around it, so
form semantics, `checked`, `disabled` and `aria-invalid` work unchanged and the browser's own keyboard and
label behaviour is kept.

**4. Controls share one focus ring.** Keyboard focus is the one global `:focus-visible` outline in `index.css`.
`ui/input` and `ui/select` mark focus with the border colour instead. The named exceptions are the popup
containers in `ui/dialog` and `ui/dropdown-menu`, the command palette's search field and the graph handles.
Pills, tracks, chips and the tab strip draw no border.

**5. State controls press-scale but swap state colours instantly.** The `pressable-toggle` utility keeps the press
scale and no colour transition, so a keyboard action never animates. The tab indicator and the checkbox change
instantly too.

**6. `--emphasis` is a mark token, not a `StatusTone`.** Code built on top of core keeps exhaustive
`Record<StatusTone, …>` tables, and a new tone member would stop it compiling. So the token has no entry in
`STATUS_TONE_CLASSES`; `CalloutTone` widens `StatusTone` with `"emphasis"` for `StatusCallout` alone.
`EMPHASIS_TONE_CLASSES` carries only the classes its callout reads, `callout` and `text`.
The value is iris: `#907aa9` in light and `#c4a7e7` in dark. Iris is otherwise the action and focus colour, and
the four emphasis sites are not states, so they do not borrow a status colour. Paused stays neutral grey with ⏸.

**7. A scanner enforces it.** `web-ui/src/__tests__/block-hygiene.ts` adds four rules to the four recipes it had.
All four read one line at a time:
- `self-ring`, over `.ts` and `.tsx`, so constants, `cva()` strings and template literals are read too. It matches
  `outline-none`, `focus-visible:ring-*`, `focus-visible:outline-*` (each with an optional `!`) and
  `focus-visible:border-ring`.
- `raw-label`, `raw-checkbox` and `raw-tab`, over `.tsx`: `<label `, `type="checkbox"` or `role="tab"` / `role="tablist"`.

Recipe exceptions grow from three `ui/` files to seven, adding `label.tsx`, `field.tsx`, `checkbox.tsx` and
`tabs.tsx`. `self-ring` has its own six-file allowlist, so a focus exception does not switch the recipes off.

## Consequences

- A page that needs a control shape the blocks lack extends the block with an optional prop, so every existing
  caller keeps working.
- The line-based rules read one line at a time, so a class or element split across lines, or built by a helper,
  is not seen; review still has to catch those.
- A downstream build can call `findBlockCopies` and `scanBlockSource` to scan its own tree, and keeps compiling
  against `StatusTone` unchanged.
