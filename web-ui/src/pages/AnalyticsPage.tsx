import { useState } from "react";
import {
  useAnalyticsOverview,
  useRunTrend,
  useTemplateAnalytics,
  useNodeAnalytics,
  useBottlenecks,
  useRoadmapStatusCounts,
  useRoadmapThroughput,
} from "@/hooks/useAnalytics";
import { usePageEnter } from "@/hooks/usePageEnter";
import { Skeleton } from "@/components/ui/skeleton";
import { AnalyticsSection } from "@/components/analytics/AnalyticsSection";
import { OverviewStats } from "@/components/analytics/OverviewStats";
import { StatRow, StatRowSkeleton } from "@/components/analytics/StatRow";
import PeriodSelector from "@/components/analytics/PeriodSelector";
import RunTrendChart from "@/components/analytics/RunTrendChart";
import BottleneckChart from "@/components/analytics/BottleneckChart";
import TemplateTable from "@/components/analytics/TemplateTable";
import NodeTable from "@/components/analytics/NodeTable";
import RoadmapThroughputChart from "@/components/analytics/RoadmapThroughputChart";
import UsageAttention from "@/components/analytics/UsageAttention";
import UsageDashboard from "@/components/analytics/UsageDashboard";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import { enterStyle } from "@/lib/motion";

const STATUS_LABELS: Record<string, string> = {
  backlog: "Backlog",
  in_progress: "In Progress",
  done: "Done",
};

export default function AnalyticsPage() {
  const [period, setPeriod] = useState("30d");

  const overview = useAnalyticsOverview(period);
  const trend = useRunTrend(period);
  const templates = useTemplateAnalytics(period);
  const nodes = useNodeAnalytics(period);
  const bottlenecks = useBottlenecks(period);
  const statusCounts = useRoadmapStatusCounts();
  const throughput = useRoadmapThroughput(period);

  // Each section owns its loading, so the page is settled from its first render.
  const pageEnter = usePageEnter(true);
  const updating = [overview, trend, templates, nodes, bottlenecks, statusCounts, throughput].some(
    (q) => q.isPlaceholderData,
  );

  return (
    <PageShell spacing="relaxed" {...pageEnter}>
      <PageHeader
        title="Analytics"
        enterIndex={0}
        toolbar={
          <>
            <PeriodSelector value={period} onChange={setPeriod} />
            {updating && (
              <span role="status" className="text-xs text-muted-foreground">
                Updating…
              </span>
            )}
          </>
        }
      />

      <UsageAttention enterIndex={1} />

      <OverviewStats query={overview} enterIndex={2} />

      <AnalyticsSection
        title="Run Trend"
        data-testid="analytics-run-trend"
        query={trend}
        error="Failed to load the run trend."
        loading={<Skeleton className="h-64 w-full" />}
        enterIndex={3}
      >
        {trend.data && <RunTrendChart points={trend.data.points} />}
      </AnalyticsSection>

      <div className="motion-enter grid gap-6 lg:grid-cols-2" style={enterStyle(4)}>
        <AnalyticsSection
          title="Templates"
          data-testid="analytics-templates"
          query={templates}
          error="Failed to load template analytics."
          loading={<Skeleton className="h-32 w-full" />}
        >
          {templates.data && <TemplateTable templates={templates.data.templates} />}
        </AnalyticsSection>
        <AnalyticsSection
          title="Bottlenecks"
          data-testid="analytics-bottlenecks"
          query={bottlenecks}
          error="Failed to load bottlenecks."
          loading={<Skeleton className="h-72 w-full" />}
        >
          {bottlenecks.data && <BottleneckChart bottlenecks={bottlenecks.data.bottlenecks} />}
        </AnalyticsSection>
      </div>

      <AnalyticsSection
        title="Node Executions"
        data-testid="analytics-nodes"
        query={nodes}
        error="Failed to load node executions."
        loading={<Skeleton className="h-32 w-full" />}
        enterIndex={5}
      >
        {nodes.data && <NodeTable nodes={nodes.data.nodes} />}
      </AnalyticsSection>

      <div className="motion-enter grid gap-6 lg:grid-cols-2" style={enterStyle(6)}>
        <AnalyticsSection
          title="Tasks right now"
          data-testid="analytics-tasks-now"
          query={statusCounts}
          error="Failed to load task counts."
          loading={<StatRowSkeleton count={3} columns={3} />}
        >
          {statusCounts.data && (
            <StatRow
              aria-label="Tasks right now"
              columns={3}
              stats={(["backlog", "in_progress", "done"] as const).map((status) => ({
                key: status,
                label: STATUS_LABELS[status],
                value: statusCounts.data.statuses.find((s) => s.status === status)?.count ?? 0,
                "data-testid": `analytics-stat-${status.replace("_", "-")}`,
              }))}
            />
          )}
        </AnalyticsSection>
        <AnalyticsSection
          title="Task Throughput"
          data-testid="analytics-throughput"
          query={throughput}
          error="Failed to load task throughput."
          loading={<Skeleton className="h-48 w-full" />}
        >
          {throughput.data && <RoadmapThroughputChart points={throughput.data.points} />}
        </AnalyticsSection>
      </div>

      <UsageDashboard enterIndex={6} />
    </PageShell>
  );
}
