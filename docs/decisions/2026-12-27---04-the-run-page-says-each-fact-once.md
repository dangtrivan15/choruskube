# The run page says each fact once

**Status:** current; supersedes the run header's meta line of facts and the banner's link rule of [2026-12-25---01-pages-enter-with-a-rise-and-the-run-page-leads-with-its-run.md](2026-12-25---01-pages-enter-with-a-rise-and-the-run-page-leads-with-its-run.md), and the Story page's level on the meta line of [2026-12-25---05-detail-pages-name-their-place-act-by-state-and-show-each-field-once.md](2026-12-25---05-detail-pages-name-their-place-act-by-state-and-show-each-field-once.md)

## Context

A waiting run said "Review" three times: the header's button, the attention banner above the graph and the node panel. The line under the
title held a dozen facts of which only the status, the Tasks merged and the pull requests change while a person watches. Every
loop-back edge of the graph was labelled whether or not the run had taken it. A node panel listed every review it ever had, and a Story with a
live run said so in a callout and again in its Run controls.

## Decision

**1. The banner shows only when it adds something.** On tablet and desktop it is hidden when exactly one node needs attention, that node waits
on a person, and the header's Review button opens it. A failure, a second waiting node, or a gate the header does not open keeps it.

**2. The line under the title holds what changes.** The status, the held approval, "Tasks N of M merged" while some Task is not merged into the story
branch, the pull requests as repo-and-arrow chips named by their full titles, and a Details button. Details is a popover, not a hover, because a
tablet has no hover. It holds the template name, the run id in full with a copy button, the exact start and its age, Autopilot as a link, the spec
version, the request and the pull requests by repo and title. The phone's compact header is unchanged: its Run info sheet is its Details.

**3. A loop-back is labelled when it matters.** A send-back edge the run has not taken has no label or glyph and a fainter stroke. It is labelled
once taken, or while either endpoint is selected, the rule hub edges already follow.

**4. Review history opens on the latest review.** The newest by timestamp shows; "Show N earlier reviews" opens the rest.

**5. A Story's live run is one meta link.** "Run in progress · N of M merged ↗" replaces the level badge's slot and the live callout. N counts Tasks
merged into the story branch. The "done" count beside it stays as it was: a Task is done only when its run finishes. Blocked callouts stay.

## Why not the alternatives

The Tasks chip could stay for ever, but once every Task is merged it repeats what the Story Tasks list in the node panel's empty state says. Details could
open on hover, which a touch screen cannot do.
