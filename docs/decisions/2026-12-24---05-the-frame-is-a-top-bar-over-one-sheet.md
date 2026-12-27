# The frame is a top bar over one sheet, and navigation is a menu

**Status:** current; extends [2026-12-24---04-structure-blocks-and-the-hover-lift.md](2026-12-24---04-structure-blocks-and-the-hover-lift.md) and supersedes the chart surface of [2026-12-24---01-palette-e-flat-tiers-and-lively-motion.md](2026-12-24---01-palette-e-flat-tiers-and-lively-motion.md); its title width beside actions on the detail pages is superseded by [2026-12-25---05-detail-pages-name-their-place-act-by-state-and-show-each-field-once.md](2026-12-25---05-detail-pages-name-their-place-act-by-state-and-show-each-field-once.md) and its chart canvas by [2026-12-25---06-analytics-leads-with-its-numbers-and-docs-read-in-order.md](2026-12-25---06-analytics-leads-with-its-numbers-and-docs-read-in-order.md); its role badge on the trigger on a phone is superseded by [2026-12-26---02-on-a-phone-the-role-sits-in-the-account-menu.md](2026-12-26---02-on-a-phone-the-role-sits-in-the-account-menu.md); its touch-never-opens, one-mounted-at-a-time and instant-pin rules are superseded by [2026-12-27---01-a-tap-opens-the-menu-and-pinning-slides.md](2026-12-27---01-a-tap-opens-the-menu-and-pinning-slides.md); its ☰ as the pin toggle "Pin navigation" is superseded, on a device that cannot hover, by [2026-12-27---05-on-a-device-that-cannot-hover-the-menu-button-opens-the-menu.md](2026-12-27---05-on-a-device-that-cannot-hover-the-menu-button-opens-the-menu.md)

## Context

The frame was a resizable sidebar beside a padded `main`, with a separate mobile header. Navigation was always on
screen, the page padded twice (the frame and the page), and each page title competed with the sidebar's own heading.
The shared blocks gave pages one look, but the frame around them was still its own thing.

## Decision

**1. The top bar.** A 46px bar on the base tier holds, in order: ☰, the logo, the org pill, search, the approvals
chip, the activity bell, the theme toggle and the account menu. The right group is anchored right.
- The logo is not a heading; the page's `h1` is the only one.
- On phones the org pill moves into the drawer, and ☰ opens the drawer.
- The account menu renders only with auth. The role badge sits on its trigger, and Logout is inside the menu.

**2. The sheet.** `main` is one surface sheet over the base: an 8px inset, `rounded-xl`, `--elevation-sheet`, and no
shadow in dark.
- `main` pads nothing. `PageShell` pads every page (`p-4 md:p-6`), with `fill` for a full-height column and
  `width="narrow"` for detail pages. Full-bleed pages skip it.
- The `page-padding` rule in `block-hygiene` flags `p-4` with `md:p-6` in one class list outside `PageShell`. A page that trips it
  adopts `PageShell`; it never earns an exception.

**3. Navigation is one `NavMenu` in three variants, and only one is mounted at a time.**
- **Overlay** (wide, unpinned): opens on mouse hover over ☰ or the menu, closes 150ms after the pointer leaves, and
  stays open while the pointer travels between them or focus is inside it. Escape closes it and hands focus back to ☰.
  Touch and pen never open it.
- **Rail** (wide, pinned): docks beside the sheet on the base tier.
- **Drawer** (phone): a dialog opened by ☰. A stored pin is ignored on phones.
- On wide screens ☰ is the toggle "Pin navigation" with `aria-pressed`. The pin is persisted under the
  `nav-pinned` key, written only when toggled. It defaults to unpinned: `NAV_PINNED_DEFAULT` is the one place the
  app states that, and every test that assumes unpinned stores `nav-pinned=false` itself, so changing the constant
  fails only the tests that check the default.

**4. Keyboard reach when unpinned.** Focus never opens the hover menu, because a menu opened on focus would sit over the
page while Tab walks the rest of the bar. A closed overlay is inert, so Tab from ☰ skips it. A keyboard user reaches
navigation by pinning (Enter or Space on ☰), by the command palette (⌘K) or by the g-keys; every core item has a g-key.
The "Main" landmark and the nudge link are reachable only while pinned or in the drawer.

**5. Motion.** The `motion-nav` tokens drive a short slide and fade, with a stagger on the items. A keyboard close,
a focus-out close, a route-change close and a pin toggle never animate. `visibility` flips at the end of the exit, so
a closed menu is neither seen nor focusable. Reduced motion zeroes the shift and the stagger and keeps the fade.

**6. One `h1` per page.** `PageHeader`'s title is that `h1`: its type and top alignment are fixed, and it wraps at
spaces. A title with no actions beside it also takes `min-w-0`, so one long word breaks instead of overflowing the
row; beside actions it keeps its longest word's width. It takes
optional `breadcrumb` and `meta` slots, and its `children` are the page's actions. A page's sub-sections are `h2`
and the detail pages' titles are `PageHeader`s. Markdown renders one level down (`#` as `h2`), so a description or a
doc cannot add a second `h1`. When neither new slot is passed, `PageHeader` keeps its element structure.

**7. Charts.** A chart's canvas is a Card's well over the sheet, not `--card`. The contrast gate measures chart ink
against that canvas and against `--card`. In dark, `--chart-4` and `--chart-reference` lift by the ink rule to clear
3:1 on it.

**8. Dark elevation.** The hover lift adds a 1px hairline light ring in dark, because a black shadow alone does not
read on the dark sheet.

**9. Shortcut hints are true.** `g d` and `g p` are wired. A hint is plain text and `aria-hidden`, so a nav link's
accessible name is its label.

**10. The extension seam is unchanged.** The frame reads `navItems`, `showSaaSNudge` and `keyboardSequences` from the
extensions as before, and `PageShell`, `PageHeader`, `NavItem` and the nav test ids keep their contracts. The
`--sidebar*` tokens stay defined and gated, though core no longer uses them.

## Consequences

- The sheet pads nothing, so a new page without `PageShell` renders flush to the sheet's edge; the scanner catches the
  copied padding, not the missing shell.
- Navigation is hidden by default, so a spec or a script that clicks a nav item opens the menu first. E2E has one
  helper for it, and a pointer left resting on ☰ over an open overlay blocks clicks on the content beneath it.
- The pin default is a product call that costs one constant to change; the e2e helper `closeNavMenu` returns early
  on a docked rail, so a pinned default leaves it working.
- Unpinned keyboard users take one extra keystroke (pin) or a shortcut to reach the nav landmark; the cost is accepted
  to keep Tab from stopping on a menu that is not visible.
