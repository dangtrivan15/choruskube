# Palette E: flat tiers, hue-true inks, borderless surfaces and Lively motion

**Status:** current; its animated-property list is superseded by [2026-12-24---04-structure-blocks-and-the-hover-lift.md](2026-12-24---04-structure-blocks-and-the-hover-lift.md) and its chart surface by [2026-12-24---05-the-frame-is-a-top-bar-over-one-sheet.md](2026-12-24---05-the-frame-is-a-top-bar-over-one-sheet.md)

## Context

The web UI's light theme sat on a glass layer: a gradient body, radial overlays, a dot grid and
translucent `--surface-glass*` cards. Text inks that missed WCAG AA were corrected by mixing the
canonical colour toward `--foreground` in sRGB (the second rung of
`docs/decisions/2026-09-26---01-aa-contrast-text-and-controls.md`), and the contrast gate modelled a
"bounded light canvas" built from the gradient's stops. Every card, panel, pill and table cell wore a
border, hover washes vanished on the overlay tone because `--accent`, `--secondary` and `--muted` all
equalled it, and motion was a mix of `transition-all`, tw-animate classes, `animate-pulse` and
Radix-era `data-[state=…]` selectors that no longer matched Base UI.

The redesign needed one flat palette with a small number of tones, a contrast rule that survives flat
tiers, and one motion system that every primitive shares.

## Decision

**1. Palette E: flat Rose Pine Dawn in light, Rose Pine main in dark.** The glass card treatment, body
gradient and radials, dot grid and `--surface-glass*` tokens are gone. Canonical Rose Pine hues are
used as-is on fills, lines, dots, rings and other marks.

**2. Ink tokens are computed, not mixed.** A colour used as text, or as a fill under text, is moved by
`adjustInkOklch` (`web-ui/src/lib/__tests__/helpers/colorMetrics.ts`): it steps OKLCH lightness by 0.005
with hue and chroma held, stopping at the first step that clears 4.5:1.
- The floor is the worst-case surface the ink renders on: the overlay tone plus a 7% `--foreground` wash,
  the hovered state of anything floating. Light mode lowers L; dark mode lifts it.
- `--primary` and `--destructive` are also fills under their own labels, so they must clear 4.5:1 on their
  own 10% tint over base, surface, well and overlay (`LIGHT_OWN_TINT`, `DARK_OWN_TINT`).
- Dark `--input` is a control edge, so it is lifted to 3:1 against the dark well on the surface, the
  lightest dark control background. It is not lifted against the overlay. Inputs and select triggers carry
  no fill in either theme, so their edge sits directly on the tier beneath; a fill would drop it below 3:1.
- The step size fixes the exact hexes, so the token tests pin them: `--primary` `#6d5784` light and
  `#c4a7e7` dark, `--destructive` `#95475f` and `#f07497`, `--muted-foreground` `#635f7c` and `#9b97b5`,
  `--input` `#797593` and `#74708c`.
- A mark that always sits beside its text label may join `MARK_RELIEF` with a reason; a mark that carries
  meaning alone must clear 3:1. A floor is never lowered.

**3. Three tiers and translucent washes.** Base (`--background`) is the app frame, surface (`--card`,
opaque) is the page and its cards, overlay (`--popover`) is anything that floats: menus, selects,
tooltips, dialogs, sheets, toasts. Hover and selected washes are translucent ink over whatever lies
beneath (`--wash`, `--wash-strong`), and `--accent`, `--secondary` and `--muted` point at the wash, so hover
stays visible on the overlay tone.

**4. Borders carry meaning or go.** Borders remain on input fields (affordance), focus rings and the
selected-node ring. Card outlines, section separators, panel edges, status badges and callouts
(`border-transparent` in the recipes), and table cell borders are removed. A card on the surface is a
"well": `--well`, the text colour at 4% over surface (5% in dark mode), with no border or shadow. Spacing,
tone and small uppercase section labels do the grouping.

**5. Status tones.** `statusTone` is unchanged except for `accent` (held or paused by a person), which now
shares neutral's colour. Paused indicators (the run badge, the node detail badge and graph nodes) carry a
⏸ glyph (`Pause`, `aria-hidden`) beside their word, because colour no longer tells paused from pending; any
future paused or held indicator does the same. The `accent` key stays in `StatusTone` and
`STATUS_TONE_CLASSES`. The pin that made `--destructive` equal `--status-error` is retired: destructive is a
deepened ink, status-error stays canonical love, and the test asserts they share a hue instead of a hex.

**6. Tints and charts sit on the surface.** `bg-tint-*` and `bg-tint-strong-*` mix over `--card`, so a
tint is one solid colour on any tier, and charts render on `--card`.

**7. One focus ring.** A single global `:focus-visible` rule draws a 2px `--ring` outline (iris in both themes) with a 2px offset.
Shared control primitives do not carry their own ring classes.

**8. Lively motion, in CSS only.** Tokens (`--ease-out`, `--ease-drawer`, `--ease-spring`, and the
`--dur-*` set) and `@utility` recipes (`pressable`, `motion-popup`, `motion-dialog`, `motion-backdrop`,
`motion-sheet`, `motion-drawer`, `motion-breathe` and others) live in `web-ui/src/index.css`, keyed on Base
UI's `data-starting-style` and `data-ending-style`, so opening animates as well as closing.
- Exit is always faster than enter.
- Only `transform`, `opacity` and `filter` animate; a colour transition is allowed for hover feedback. The
  toast rule restates sonner's own transition list (it also moves `height` and `box-shadow`), changing the
  transform to `var(--dur-toast-in)` (420ms) with the `--ease-spring-toast` curve. Toasts exit over 180ms
  (`--dur-toast-out`) ease-out, and a toast being swiped is untransitioned, so it tracks the pointer.
- Selects aligned over their trigger open without motion, because the popup is placed over the trigger it
  replaces; menus, unaligned selects and tooltips use the popup recipe.
- Keyboard-initiated actions do not animate. Today that covers the command palette, and it covers any
  keyboard-driven navigation motion added later.
- Under `prefers-reduced-motion`, the `--scale-*` and `--shift-*` tokens go to neutral and `motion-breathe`
  stops; opacity fades stay. Any future lift or blur token joins that block.
- `web-ui/src/__tests__/motion-hygiene.ts` fails the build on `transition-all`, `will-change`, tw-animate
  classes, and `animate-pulse` outside the skeleton.

## Why not the alternatives

- **Mixing toward text in sRGB** (the old second rung). It does not hold hue: it moved iris about 11° and
  love about 43° in OKLCH hue, and cut love's chroma by about 41%, so a "deepened" love read as brown. The
  OKLCH rule holds H and C and moves only L.
- **A pine-led palette.** Pine is 3.4:1 on the dark base, so actions would have to become foam, the
  colour of "completed", which would then mean two things.
- **A rose tint for active and paused states.** It reads pink, and rose is kept for the logo gradient.
- **Iris for paused.** It is the action colour; a paused indicator would look clickable. Neutral plus a
  glyph shares no colour with any action.
- **A surface-tone panel with a shadow in place of the overlay tone.** Shadows vanish against a dark
  background, so the panel would lose its edge in dark mode; a distinct tone survives in both.
- **The Crisp motion style.** The rejected Crisp option timed transitions at 140–220ms with a strong ease-out and no overshoot, and was
  the recommendation. The owner chose Lively, which enters over 190–420ms (menus 190ms, panels 320ms, dialogs
  340ms, toasts 420ms) and exits faster, at 110–180ms, with spring curves on dialogs (`--ease-spring`) and
  toasts (`--ease-spring-toast`). Staggered entries and hover
  lift are the style later page work follows, not something shipped here.

## Consequences

- A change to any ink token is a change to the gate: edit `index.css`, rerun the metrics, and let the
  tests pin the new hex. Never hand-tune a hex.
- The contrast gate models flat tiers, not gradient stops, so a new tone needs a floor in
  `colorMetrics.ts` before it can host text.
- A new overlay uses the shared recipes; a hand-written transition fails `motion-hygiene`.
- The first `:root` and `.dark` blocks in `index.css` remain the theme blocks that the token tests read;
  the motion tokens sit in a later block.
- Downstream builds keep the shadcn token names, the `bg-tint-*` utilities and the `STATUS_TONE_CLASSES`
  keys; only their values change.
- `web-ui/docs/light-theme-rose-pine-audit.md` is historical.
