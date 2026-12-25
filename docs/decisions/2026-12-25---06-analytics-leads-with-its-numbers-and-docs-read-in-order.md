# Analytics leads with its numbers, and docs read in order

**Status:** current; extends [2026-09-25---02-chart-series-style-registry.md](2026-09-25---02-chart-series-style-registry.md), [2026-12-24---02-pages-compose-shared-blocks.md](2026-12-24---02-pages-compose-shared-blocks.md), [2026-12-25---01-pages-enter-with-a-rise-and-the-run-page-leads-with-its-run.md](2026-12-25---01-pages-enter-with-a-rise-and-the-run-page-leads-with-its-run.md) and [2026-12-25---03-work-lists-are-rows-and-a-story-run-is-named-by-its-story.md](2026-12-25---03-work-lists-are-rows-and-a-story-run-is-named-by-its-story.md), and supersedes the chart canvas of [2026-12-24---05-the-frame-is-a-top-bar-over-one-sheet.md](2026-12-24---05-the-frame-is-a-top-bar-over-one-sheet.md)

## Context

Analytics opened with seven boxed tiles, two of which said one fact (Completed and Success Rate), and with Resource
Usage above everything else. Its sections were Cards, and a failed query rendered nothing at all, so a section could
vanish without a word. A section still showing the previous period's numbers gave no sign of it. The period was a
control on the title row, in "Last 24 hours" form, which needs 427px of segments in a 327px track. The analytics
tables were raw tables with a rule under every row and showed node labels as raw slugs. Recharts drew a grey axis
line and tick marks no theme reaches, a tooltip on the card tier with a border, and replayed a 1500ms draw on every
data change, a keyboard one included.

A build that serves no usage endpoint, which is every core install, held a skeleton through three retries and then
showed an error. The docs page titled a document with a raw 24px `h1` and no heading at all in its not-found and
failed states, answered a missing document with "Failed to load" after three retries, dropped a cached document
when a refetch failed, ran the full width of the sheet at about 170 characters a line, and offered no way on from
a document except back to the index. A document's top heading rendered `h3` under the page's `h1`, at 24px, the size of the
title over it. The not-found page was a "404" `h1` with a loose line under it.

## Decision

**1. Analytics leads with its numbers.** The period is the toolbar's filter, "24 hours", "7 days", "30 days" and
"90 days" with the long form as each option's title, in a group named "Time period". Six numbers sit in one
unboxed row (two columns on a phone) under the header: Runs, Completed, Failed, Avg duration, P50 duration and P95 duration. Completed carries
its share of all runs beside it, because a separate Success Rate repeated it. "Tasks right now" is named so because
it counts the roadmap as it stands and ignores the period. The owner chose this row over one headline line in the
header and over today's tiles: the numbers are the content of this page, and 12px muted ink is how the other pages
say "secondary".

**2. Sections sit on the sheet, and each fails and waits out loud.** An `AnalyticsSection` is an `h2` label over a
body, split from the next by spacing alone; the owner chose that over a well per section. Its body renders through
`ListState`, so a failed section shows its own error with Retry, and a section that failed on a refetch keeps the
data it had. Every section has its own query, except the two usage sections, which share one: one failing leaves the others. A body still showing the previous
period's data carries `aria-busy` and takes no dim, because a dimmed body would drop its text below AA. The toolbar
beside the period says "Updating…" while any section is in that state, and the overview row follows the same rule.
The analytics tables are the `Table` block, with one header rule and a hover wash, and node labels read in words on
the tables and on the Bottlenecks axis, as they do on the run page.

**3. Usage comes last, and a build without quotas shows nothing for it.** The usage query reads a 404 as `null`, as
`useGitHubCredential` reads a missing credential, and stops polling on it. A `null` result renders no section and
no callout, so core shows its usage skeleton only while its one request is in flight, and no error and no retry. Only a 404 hides the section: a 401, 403, 5xx or
a network failure keeps its error and Retry. The docs query reads a 404 the same way. A downstream usage endpoint
that answers 404 for a reason other than "no quotas" is therefore hidden, not reported. Usage sits after the
roadmap sections, and a quota at 80% or more of its limit is named in one callout under the header, so a near limit is
attention at the top and a quota under its limit is reference below. The callout repeats the two facts the meters
show, as the run page's banner repeats its node. The owner chose usage last with the callout over usage first, as
it was.

**4. Charts.** A tooltip floats on the overlay tier with its shadow, a 10px radius and no frame, and its cursor is a
wash. Axes draw no line and no tick mark, because Recharts' own are a fixed grey. Series do not animate: the library
animates geometry by script on every data change, keyboard ones included, and a chart's entrance is its section's
rise. A tooltip does not animate between points either. The tooltip's recipe lives in `chartSeriesStyles.ts`; each chart turns off its axis lines, tick marks and series
animation, and a source scan pins every chart to both.

**5. Chart colours on the flat canvas.** [2026-09-25---02-chart-series-style-registry.md](2026-09-25---02-chart-series-style-registry.md) stands with no token
change. A chart is drawn on the sheet, not on a well, and the gate measures the series on the sheet and on a well
over it, so a chart set on a Card stays legible. Every series clears 3:1 on both. Measured contrast of each series'
token:

| Series (token) | Light sheet | Light well | Dark sheet | Dark well |
|---|---|---|---|---|
| Completed, Done (`--status-success`) | 3.30 | 3.11 | 9.68 | 8.59 |
| Failed (`--status-error`) | 4.04 | 3.81 | 5.67 | 5.03 |
| Total (`--chart-reference`) | 7.00 | 6.61 | 3.49 | 3.09 |
| Avg (`--chart-4`) | 5.88 | 5.55 | 3.44 | 3.05 |
| P95 (`--chart-2`) | 3.65 | 3.44 | 7.88 | 6.99 |

The lowest on the sheet is light Completed at 3.30:1, and on a well dark Avg at 3.05:1. Chart text is the
foreground ink and clears 4.5:1 on the tooltip's tier: 6.07:1 in light and 11.51:1 in dark.

**6. Docs.**
- Every state that knows its title has the `PageHeader` `h1`, under a "Documentation" breadcrumb that replaces the
  back link. The title comes from the index while the document loads; a direct link shows skeletons and no heading, as the
  run page's loading state does, until the index or the document supplies a title, or the load fails and the page is
  titled "Documentation".
- A missing document is "Documentation page not found", reached by a 404 as well as by an empty body. A failed load
  is the `ListState` error with Retry, and a refetch that fails keeps the document already shown.
- Docs read at the narrow measure, 720px of content.
- A document's shallowest heading renders `h2` under the page's `h1`, whatever depth the markdown starts at, and
  prose headings are sized by their rendered level, all under the page title.
- A document links to the document before it and after it in the index's order, at its end. The owner chose
  previous and next over a breadcrumb alone, and over a rail beside the document, though the redesign's scope was
  presentation: docs written as an ordered sequence had no way on except back to the index.
- A document reached by previous or next opens at the top of the sheet, because the frame starts every path at the
  top ([2026-12-25---05-detail-pages-name-their-place-act-by-state-and-show-each-field-once.md](2026-12-25---05-detail-pages-name-their-place-act-by-state-and-show-each-field-once.md));
  the doc page keeps no reset of its own.
- The index keeps its clickable cards, which lift. A card rises from its list item, because the entrance and the lift
  both move `translate`.

**7. Not found.** One `h1`, "Page not found", with the path it could not find on the meta line, and its single way
back to Runs. Only the title says "not found". More links would be a menu the frame already has.

## What stays open

- The run trend is not zero-filled: it plots the days the server returns, and a day without runs is absent from
  the line.
- A downstream usage endpoint that answers 404 for another reason hides the section instead of reporting it.

## Consequences

- A new analytics section is an `AnalyticsSection` fed by its own query, never a bare chart: its error, its cached
  data and its busy state come with it. Its body is not dimmed, and its charts take their options from
  `chartSeriesStyles.ts`.
- A query that a build may not serve reads a 404 as `null` at its query function and treats `null` as "not here".
- Flipping an owner choice above means editing this entry's sentence before merge, because its body is immutable
  afterwards.
