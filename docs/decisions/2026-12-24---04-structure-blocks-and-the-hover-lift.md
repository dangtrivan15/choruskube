# Structure is shared blocks too, and a card lifts with `translate`

**Status:** current; extends [2026-12-24---02-pages-compose-shared-blocks.md](2026-12-24---02-pages-compose-shared-blocks.md) and supersedes the animated-property list of [2026-12-24---01-palette-e-flat-tiers-and-lively-motion.md](2026-12-24---01-palette-e-flat-tiers-and-lively-motion.md); its animated-property list does not govern the pinned rail's width and margin, per [2026-12-27---01-a-tap-opens-the-menu-and-pinning-slides.md](2026-12-27---01-a-tap-opens-the-menu-and-pinning-slides.md)

## Context

The shared-block rule covered states, forms and controls, but pages still drew their own structure: outlined boxes
with their own radius and fill, divided rows, uppercase section labels, back links and raw `<button>` elements. Each
copy drifted, so the same shape had several looks and several type sizes, and nothing marked a clickable card as one.

## Decision

**1. The structure blocks.** A page chooses the words; a block renders.
- `Card` is the well: borderless, a 4% wash over whatever lies beneath it (today the page base). `render` hands it another element, and `interactive` makes it a
  clickable card that lifts.
- `SectionHeading` is a heading (`h2` to `h6`) in the section-label or title type. `sectionHeadingVariants()` gives
  non-heading text the same type. A collapsible one renders its toggle inside the heading, with `aria-expanded`.
- `BackLink` is the arrow-and-label link back to a parent page.
- `ListRow` is a row in a list: no resting tone, no divider, a hover wash.
- `BoardColumn` and `BoardCard`, in `ui/Board.tsx`, are the drag-and-drop board's column and card.

**2. One block per shape.** A row in a divided list is a `ListRow`. An outlined box is a `Card`, and a clickable one
is `interactive`. A Card inside a Card takes the opaque surface (`in-data-[slot=card]:bg-card`), so a control inside
never sits on two washes. The owner chose that after a side-by-side demo: a second well would drop the dark `--input`
edge below the 3:1 contrast a control edge needs.

**3. The section label is one recipe.** `text-[11px] leading-4 font-semibold uppercase
tracking-[0.04em] text-muted-foreground`. `Label`'s eyebrow shares it. A panel's title belongs to the panel block, not to
`SectionHeading`.

**4. `PageHeader` stays the block for a page's title.** A page's sub-sections are `SectionHeading`s one level under it.

**5. The hover lift moves a card with `translate`, never `transform`.**
- It animates `translate` and the opacity of a shadow drawn on `::after`, so no layout or paint property moves.
- It applies only to fine hovering pointers, and reduced motion sets `--shift-lift` to zero.
- It never sits beside `pressable`, `pressable-toggle` or a `transition-*` utility on one element: each owns the
  element's transition.
- dnd-kit drags a card through its inline `style.transform`. Because the lift uses `translate`, that transform never
  animates, so a cancelled or keyboard drag ends instantly and a keyboard action never animates.
- While a card is dragged it drops the lift and takes `relative z-10`. `hover-lift` sets `position: relative`, which
  puts every resting card in the positioned layer, so the dragged card needs its own `z-10` to paint above the cards it
  passes.

**6. A clickable control is the shared `Button`**, unless a block renders it (a `render={<button />}` Card, a
`SectionHeading` toggle) or it is a canvas hit area. A control that only navigates is a `Link`. The scanner lists the
exceptions.

**7. Section separators give way to spacing and labels.** A heading and the space around it separate sections, not a
rule between them.

**8. A scanner enforces it.** `web-ui/src/__tests__/block-hygiene.ts` gains six rules:
- `section-label`, `list-row` and `hand-card`: class recipes that copy a block, matched on whole class literals.
  - `section-label`: `uppercase` with `tracking-wide` and `text-muted-foreground`, or `uppercase` with
    `tracking-[0.04em]`.
  - `list-row`: `p-3` with `border-b`, or `rounded-lg p-3 hover:bg-wash`.
  - `hand-card`: `rounded-lg border` with `bg-card` or `bg-popover`, or `rounded-md border bg-muted/30 p-3`.
- `motion-clash`: a literal holding two of `pressable`, `pressable-toggle` and `hover-lift`, or one of them beside a
  `transition` utility.
- `back-link`: `<ArrowLeft`, over `.tsx`.
- `raw-button`: `<button` opening an element, over `.tsx`, not preceded by `render={`.

`raw-button` has its own allowlist of six files, `ACCEPTED_BUTTON_EXCEPTIONS`, so a button exception does not switch
the other rules off. Every line rule now skips a line whose trimmed text starts with `//`, `/*`, `*` or `{/*`, because
a comment can name an element it does not render. Recipe exceptions grow from seven `ui/` files to ten, adding
`SectionHeading.tsx`, `BackLink.tsx` and `ListRow.tsx`.

## Consequences

- A page that needs a structure the blocks lack extends the block with an optional prop, so every existing caller
  keeps working.
- The class rules read whole string literals, and the line rules read one line at a time, so a recipe split across
  literals or a tag split across lines is not seen; review still has to catch those.
- `raw-button` matches the opening `<button`, so a multi-line element is seen on its first line.
- A downstream build can call `findBlockCopies` and `scanBlockSource` to scan its own tree.
- `motion-clash` reads class literals only. A `<Card interactive className="transition-…">` or
  `<Button className="transition-…">` clash is not seen, because `hover-lift` and `pressable` come from
  `card.tsx` and `cva` strings, not from the literal.
- The no-fill outlined box (`rounded-md border p-3`) is guarded when the remaining candidate-editor boxes convert in a
  later page pass.
