# On a device that cannot hover, the menu button opens the menu

**Status:** current; supersedes, on a device that cannot hover, the keyboard-pins rule of [2026-12-27---01-a-tap-opens-the-menu-and-pinning-slides.md](2026-12-27---01-a-tap-opens-the-menu-and-pinning-slides.md) and the pin-toggle role of ☰ in [2026-12-24---05-the-frame-is-a-top-bar-over-one-sheet.md](2026-12-24---05-the-frame-is-a-top-bar-over-one-sheet.md)

## Context

A device whose primary input cannot hover never hover-opens the overlay, and a tap there opens it. A screen reader on
such a device, VoiceOver on an iPad, activates ☰ with a simulated touch, which opens the overlay, or with a plain click,
which pinned. The two cannot be told apart in advance, yet ☰ announced "Pin navigation" with a pressed state for both,
so what it said was wrong for one of them.

## Decision

**1. On a device whose primary input cannot hover (`(hover: none)`), an unpinned ☰ is the menu button for every
activation.** A tap, Enter or Space, and a screen reader's activation all open the floating menu, and a second one
closes it. ☰ is announced as "Open navigation menu" with `aria-expanded`, and has no `aria-pressed`. Pinning is the
menu's "Pin menu" button.

**2. A pinned ☰ is the pin toggle everywhere.** It is "Pin navigation" with `aria-pressed="true"`, and any activation
unpins.

**3. A close with no exit forgets the tap.** Escape, a route change and a click on a link close at once, so they also
clear the flag that offers "Pin menu"; a later hover-open no longer shows it. An outside tap and a second tap keep it
through the exit, as before.

## What stays

- On a device that can hover, everything is unchanged: ☰ is the toggle "Pin navigation" with `aria-pressed`, a mouse
  click and Enter or Space pin, and hover opens the menu.
- A touch tap on a hover-capable touchscreen still opens the menu rather than pinning.
- The narrow layout's drawer button is a separate control and is untouched.

## Consequences

- On a touch-primary device, a hardware keyboard opens the menu rather than pinning; Enter on ☰, then on "Pin menu",
  pins.
- This replaces two sentences, each only on a device that cannot hover: "Enter or Space on ☰ pins; a keyboard click is
  never a tap" (2026-12-27---01), and "On wide screens ☰ is the toggle 'Pin navigation' with `aria-pressed`"
  (2026-12-24---05).
- A device that reports it can hover but is driven by touch keeps the earlier behaviour; the page trusts the browser's
  report of the primary input.
