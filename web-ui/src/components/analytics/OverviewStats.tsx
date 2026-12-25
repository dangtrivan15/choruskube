import { ListState, listStatus } from "@/components/ui/ListState";
import { StatRow, StatRowSkeleton } from "@/components/analytics/StatRow";
import type { SectionQuery } from "@/components/analytics/AnalyticsSection";
import { formatDuration } from "@/components/analytics/analyticsFormat";
import type { AnalyticsOverviewResponse } from "@/lib/types";
import { enterStyle } from "@/lib/motion";

export function OverviewStats({
  query,
  enterIndex,
}: {
  query: SectionQuery & { data: AnalyticsOverviewResponse | undefined };
  enterIndex: number;
}) {
  const { data } = query;
  return (
    <section
      data-testid="analytics-overview-section"
      aria-label="Run overview"
      className="motion-enter min-w-0"
      style={enterStyle(enterIndex)}
    >
      {/* aria-busy marks numbers still from the previous period; a dim would drop their text below AA. */}
      <div aria-busy={query.isPlaceholderData || undefined}>
        <ListState
          status={listStatus(query, false)}
          loading={<StatRowSkeleton count={6} columns={6} />}
          error="Failed to load the run overview."
          onRetry={() => query.refetch?.()}
          errorTestId="analytics-overview-error"
        >
          {data && (
            <StatRow
              data-testid="analytics-overview"
              columns={6}
              stats={[
                { key: "runs", label: "Runs", value: data.totalRuns, "data-testid": "analytics-stat-runs" },
                {
                  key: "completed",
                  label: "Completed",
                  value: data.completedRuns,
                  detail: `${data.successRate.toFixed(1)}%`,
                  "data-testid": "analytics-stat-completed",
                },
                { key: "failed", label: "Failed", value: data.failedRuns, "data-testid": "analytics-stat-failed" },
                {
                  key: "avg",
                  label: "Avg duration",
                  value: formatDuration(data.avgDurationSeconds),
                  "data-testid": "analytics-stat-avg",
                },
                {
                  key: "p50",
                  label: "P50 duration",
                  value: formatDuration(data.p50DurationSeconds),
                  "data-testid": "analytics-stat-p50",
                },
                {
                  key: "p95",
                  label: "P95 duration",
                  value: formatDuration(data.p95DurationSeconds),
                  "data-testid": "analytics-stat-p95",
                },
              ]}
            />
          )}
        </ListState>
      </div>
    </section>
  );
}
