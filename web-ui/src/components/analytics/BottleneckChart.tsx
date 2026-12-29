import { memo } from "react";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from "recharts";
import EmptyState from "@/components/ui/EmptyState";
import type { BottleneckNode } from "@/lib/types";
import { bottleneckRows, formatDuration } from "./analyticsFormat";
import { CHART_SERIES_STYLES, seriesColor, chartTickProps, chartTooltipProps } from "@/lib/chartSeriesStyles";

interface BottleneckChartProps {
  bottlenecks: BottleneckNode[];
}

const { avg, p95 } = CHART_SERIES_STYLES.bottleneck;

// Series colors come from @/lib/chartSeriesStyles, so their per-theme separation is
// gated by chart-series-distinguishable.test.ts.
function BottleneckChart({ bottlenecks }: BottleneckChartProps) {
  if (bottlenecks.length === 0) {
    return (
      <EmptyState
        variant="inline"
        title="No bottleneck data for this period"
        className="flex h-72 items-center justify-center"
      />
    );
  }

  const data = bottleneckRows(bottlenecks);

  return (
    <div className="h-72 w-full" data-testid="bottleneck-chart">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 8, left: 4, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" className="stroke-border" horizontal={false} />
          <XAxis
            type="number"
            tick={chartTickProps(12)}
            axisLine={false}
            tickLine={false}
            tickFormatter={(v: number) => formatDuration(v)}
          />
          <YAxis
            type="category"
            dataKey="label"
            tick={chartTickProps(11)}
            axisLine={false}
            tickLine={false}
            width={96}
          />
          <Tooltip
            {...chartTooltipProps()}
            formatter={(value: unknown) => formatDuration(Number(value))}
          />
          <Legend wrapperStyle={{ fontSize: "0.75rem" }} labelStyle={{ color: "var(--foreground)" }} />
          {/* The library animates geometry by script on every data change, a keyboard one included; the section's rise is the entrance. */}
          <Bar
            dataKey="avgDurationSeconds"
            name={avg.label}
            className="series-avg"
            fill={seriesColor(avg)}
            radius={[0, 4, 4, 0]}
            isAnimationActive={false}
          />
          <Bar
            dataKey="p95DurationSeconds"
            name={p95.label}
            className="series-p95"
            fill={seriesColor(p95)}
            radius={[0, 4, 4, 0]}
            isAnimationActive={false}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

// Recharts replaces every series' DOM nodes each time the chart renders, even on unchanged data, so
// memo keeps a sibling Analytics section settling from swapping the paths out under a hover or a read.
export default memo(BottleneckChart);
