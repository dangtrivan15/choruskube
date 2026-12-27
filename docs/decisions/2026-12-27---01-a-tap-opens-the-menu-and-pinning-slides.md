# A tap opens the menu, and pinning and unpinning slide

**Status:** current; supersedes part of [2026-12-24---05-the-frame-is-a-top-bar-over-one-sheet.md](2026-12-24---05-the-frame-is-a-top-bar-over-one-sheet.md); its keyboard-pins rule is superseded, on a device that cannot hover, by [2026-12-27---05-on-a-device-that-cannot-hover-the-menu-button-opens-the-menu.md](2026-12-27---05-on-a-device-that-cannot-hover-the-menu-button-opens-the-menu.md)

## Context

On a touch screen in the wide layout, the only thing a tap on ☰ could do was pin. That docked a rail and narrowed the
page, so a visitor who only wanted to reach one page had to change the layout, then undo it. The earlier entry made
touch and pen unable to open the overlay, and made a pin toggle instant, so the rail appeared and vanished with the
page jumping beside it.

## Decision

**1. A tap opens the floating menu; pinning moves into it.** On a wide, unpinned screen, a touch or pen tap on ☰ opens
the overlay with its slide, and a second tap closes it. While it is open from a tap, the overlay shows a "Pin menu"
button at its foot, and that button is how a touch user pins. A pointerdown outside the menu and ☰ closes it with the
exit slide. While pinned, any click on ☰ unpins.

**2. The rail is one persistent element, and pinning slides it.** The rail is always mounted in the wide layout. Pinned,
it is 210px wide; unpinned, it is 0 wide, faded out, shifted by `--shift-nav`, `inert` and `aria-hidden`. Width,
translate and opacity ride the nav tokens, and the page glides over because the rail and the sheet share one flex row.
The collapsed rail carries no `id` and none of the live nav's test ids (only `app-nav-rail`), so the live nav stays the
only one a script or a screen reader finds.
Reduced motion snaps the width and the shift; the fade may stay.

**3. This supersedes two statements of the earlier entry:** "touch and pen never open it" and "only one is mounted at a
time" (section 3), and "a pin toggle never animates" (section 5). Only one nav is ever interactive: the overlay is
unmounted while pinned, and the rail is inert while unpinned.

## What stays

- Mouse hover opens the overlay and a mouse click on ☰ pins, as before.
- Enter or Space on ☰ pins; a keyboard click is never a tap.
- Escape and a route change close at once, with no transition, and so does a focus-out of the hover-opened menu. A
  tap-opened menu closes on an outside tap, navigation, Escape or a second tap.
- Focus never opens the menu, so Tab from ☰ still skips a closed overlay.

## Consequences

- A touch user can look at navigation without changing the layout; pinning takes one more tap, inside the menu.
- `motion-rail` is the one recipe that animates width and a margin, which are layout properties: the cost of a docked
  panel that moves the page beside it. A canvas inside the page is resized each frame during the slide.
- This is the one exception to the animated-property rule of
  [2026-12-24---04-structure-blocks-and-the-hover-lift.md](2026-12-24---04-structure-blocks-and-the-hover-lift.md),
  which allows only `transform`, `opacity`, `filter` and `translate`. The page has to reflow beside a docked rail, so
  a transform cannot do it, and pinning is a rare, deliberate action, so the per-frame layout cost is accepted. No
  other recipe may follow it; the composite-only test exempts `motion-rail` by name.
- The "Pin menu" button stays rendered while a tap-opened menu closes, so the menu does not shrink before it fades.
  After a pin from it, focus returns to ☰.
