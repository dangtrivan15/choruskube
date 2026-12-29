import { memo } from "react";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from "recharts";
import EmptyState from "@/components/ui/EmptyState";
import type { RoadmapThroughputPoint } from "@/lib/types";
import { CHART_SERIES_STYLES, seriesColor, chartTickProps, chartTooltipProps } from "@/lib/chartSeriesStyles";

interface RoadmapThroughputChartProps {
  points: RoadmapThroughputPoint[];
}

const { done } = CHART_SERIES_STYLES.roadmapThroughput;

// Series color comes from @/lib/chartSeriesStyles, so its contrast is gated by
// chart-series-distinguishable.test.ts.
function RoadmapThroughputChart({ points }: RoadmapThroughputChartProps) {
  if (points.length === 0) {
    return (
      <EmptyState
        variant="inline"
        title="No tasks completed in this period"
        className="flex h-48 items-center justify-center"
      />
    );
  }

  return (
    <div className="h-48" data-testid="roadmap-throughput-chart">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={points} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
          <XAxis
            dataKey="date"
            tick={chartTickProps(12)}
            axisLine={false}
            tickLine={false}
            tickFormatter={(v: string) => v.slice(5)}
          />
          <YAxis allowDecimals={false} tick={chartTickProps(12)} axisLine={false} tickLine={false} />
          <Tooltip {...chartTooltipProps()} />
          {/* The library animates geometry by script on every data change, a keyboard one included; the section's rise is the entrance. */}
          <Bar
            dataKey="count"
            name={done.label}
            className="series-done"
            fill={seriesColor(done)}
            radius={[4, 4, 0, 0]}
            isAnimationActive={false}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

// Recharts replaces every series' DOM nodes each time the chart renders, even on unchanged data, so
// memo keeps a sibling Analytics section settling from swapping the paths out under a hover or a read.
export default memo(RoadmapThroughputChart);
