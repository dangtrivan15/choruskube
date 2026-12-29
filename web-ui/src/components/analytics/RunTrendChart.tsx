import { memo } from "react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from "recharts";
import EmptyState from "@/components/ui/EmptyState";
import type { RunTrendPoint } from "@/lib/types";
import {
  CHART_SERIES_STYLES,
  seriesColor,
  seriesDashProps,
  chartTickProps,
  chartTooltipProps,
} from "@/lib/chartSeriesStyles";

interface RunTrendChartProps {
  points: RunTrendPoint[];
}

const { completed, failed, total } = CHART_SERIES_STYLES.runTrend;

function RunTrendChart({ points }: RunTrendChartProps) {
  if (points.length === 0) {
    return (
      <EmptyState
        variant="inline"
        title="No run data for this period"
        className="flex h-64 items-center justify-center"
      />
    );
  }

  return (
    <div className="h-64" data-testid="run-trend-chart">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={points} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
          <XAxis
            dataKey="date"
            tick={chartTickProps(12)}
            axisLine={false}
            tickLine={false}
            tickFormatter={(v: string) => v.slice(5)}
          />
          <YAxis allowDecimals={false} tick={chartTickProps(12)} axisLine={false} tickLine={false} />
          <Tooltip {...chartTooltipProps()} cursor={{ stroke: "var(--wash-strong)" }} />
          {/* iconSize 24: Recharts scales its 32-unit legend icon viewBox to iconSize,
              so the default 14px shrinks Failed's dotted pattern below legibility. */}
          <Legend
            wrapperStyle={{ fontSize: "0.75rem" }}
            labelStyle={{ color: "var(--foreground)" }}
            iconSize={24}
          />
          {/* The library animates geometry by script on every data change, a keyboard one included; the section's rise is the entrance. */}
          <Area
            type="monotone"
            dataKey="completed"
            name={completed.label}
            className="series-completed"
            stroke={seriesColor(completed)}
            fill={seriesColor(completed)}
            fillOpacity={0.1}
            strokeWidth={2}
            legendType="plainline"
            isAnimationActive={false}
            {...seriesDashProps(completed)}
          />
          <Area
            type="monotone"
            dataKey="failed"
            name={failed.label}
            className="series-failed"
            stroke={seriesColor(failed)}
            fill={seriesColor(failed)}
            fillOpacity={0.1}
            strokeWidth={2}
            legendType="plainline"
            isAnimationActive={false}
            {...seriesDashProps(failed)}
          />
          {/* Total is unfilled and painted last (on top) so it stays visible when
              every run succeeds and its value coincides with Completed's. */}
          <Area
            type="monotone"
            dataKey="total"
            name={total.label}
            className="series-total"
            stroke={seriesColor(total)}
            fill="none"
            strokeWidth={2}
            legendType="plainline"
            isAnimationActive={false}
            {...seriesDashProps(total)}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

// Recharts replaces every series' DOM nodes each time the chart renders, even on unchanged data, so
// memo keeps a sibling Analytics section settling from swapping the paths out under a hover or a read.
export default memo(RunTrendChart);
