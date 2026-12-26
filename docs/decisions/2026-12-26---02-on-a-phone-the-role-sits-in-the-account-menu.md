# On a phone the role sits in the account menu

**Status:** current; supersedes the role badge's place on a phone in [2026-12-24---05-the-frame-is-a-top-bar-over-one-sheet.md](2026-12-24---05-the-frame-is-a-top-bar-over-one-sheet.md)

## Context

With auth on, a phone-width top bar holds the menu button, the logo, search, the approvals chip, the activity bell, the
theme toggle and the account menu, whose trigger carried a role badge. At 375 wide with the approvals chip showing 128
pending, the right group needed up to 246px and only 227px was free. The account trigger ran 4.9px past the screen edge
for an operator and sat short of the 14px gutter for the other roles. Fewer pending gates, or 390 wide, still left
the trigger under the gutter.

## Decision

**Below `md` (768px) the trigger shows only the account icon, and the role shows inside the open menu**, directly under
the username, through the same badge. From `md` up the role badge sits on the trigger as before.
- `md` is the frame's phone breakpoint: below it the org pill already leaves the bar for the drawer, so "on a phone"
  means one thing across the frame.
- The trigger's accessible name still reads `Account: <user>, <Role>`, so a screen reader hears the role on a phone.
- Each viewport shows the role once: the trigger's badge is hidden below `md` and the menu's is hidden from `md` up.

## Why not shrink the badge

Letting the right group shrink would truncate the role ("Oper…") at the most common phone widths. The org pill's
trigger also shrinks, so at 768 and 1024 the group would share the squeeze with it and shorten the role and the
username where both fit today.

## Consequences

On a phone the role is one tap away instead of always on screen. The top bar fits at 375 with the approvals chip at
any count.
