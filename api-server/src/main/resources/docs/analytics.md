<!-- DO NOT add a # H1 heading here — the title comes from index.json and is rendered by the web UI -->

## Overview of the Analytics Dashboard

The **Analytics** page shows how your workflows are doing: how many runs were created and how they
ended, how long they took, how each template and node fared, which nodes take longest, and how
Tasks move through the Roadmap. In builds that report it, it also shows resource usage against its
quotas.

Open **Analytics** from the navigation menu (☰ at the top left), or press `g n`.

## Choosing a Period

The period control on the page's toolbar sets the window the run numbers, charts and tables cover:
**24 hours**, **7 days**, **30 days** (the default) or **90 days**. Each is a rolling window that
ends now.

**Tasks right now** and resource usage don't follow it: usage shows current counts, and its monthly
quotas count from the date shown under each.

While the numbers for a new period load, the previous period's stay on the page and the toolbar
says **Updating…**.

## Run Numbers

The row under the toolbar counts the runs created in the period:

| Number | What it counts |
|---|---|
| **Runs** | Every run created in the period |
| **Completed** | The runs that completed, with their share of all runs; runs still going, failed and cancelled all count against the share |
| **Failed** | The runs that failed |
| **Avg duration**, **P50 duration**, **P95 duration** | The mean, median and 95th percentile of run duration |

A run's duration is the sum of its nodes' execution times, not the time from its start to its end:
nodes that run in parallel each add their own time, and the time a human gate waits for a person
does not count. Runs with no timed node are left out of the durations.

## Run Trend

**Run Trend** plots, for each day, the runs created that day (**Total**) and how many of them are
now **Completed** or **Failed**. Completed is a solid line, Failed dotted and Total dashed. A day
with no runs has no point and no place on the axis, so the lines join the days on either side of it.

## Templates and Node Executions

**Templates** lists each template that ran with its runs, how many of them completed and failed,
and its success rate. **Node Executions** does the same for each node label across all templates:
its executions, how many completed and failed, and its success rate. Both count the runs created in
the period.

## Bottlenecks

**Bottlenecks** shows the ten nodes with the longest average execution time, each with a bar for
its average (**Avg**) and one for its 95th percentile (**P95**). Nodes are grouped by label across
templates, and only executions that started and finished count.

The time a human gate waits for a person is not part of its execution time, so a gate does not rank
here for how long it waited.

## Roadmap

**Tasks right now** counts the Tasks in **Backlog**, **In Progress** and **Done** at this moment,
whatever the period. **Task Throughput** plots, for each day in the period, the Tasks now Done that
last changed on that day.

## Resource Usage

**Resource Usage** appears only in builds that report usage. Each quota shows its current amount
against its limit, and a quota with no limit reads **Unlimited**. A quota is marked **Warning** from
80% of its limit and **Critical** from 90%, and any quota at 80% or more is also named in a line at
the top of the page, above the run numbers.

Where the build reports cluster capacity, **Cluster Resources** shows the CPU and memory allocated
against their limits the same way, marked **Monitoring Only** when those limits are not enforced.

## Using Analytics to Improve Workflows

| Observation | Suggested action |
|---|---|
| AI Agent node P95 > 30 minutes | Review agent prompts — overly broad scope causes long runs |
| Completed share < 80% | Investigate failure patterns — check error logs on failed nodes |
| Run volume dropping | Check for provisioning failures or authentication issues |
| Median duration increasing week-over-week | Review recent template changes; consider adding a checkpoint gate |
