export type ChartSeriesMark = "line" | "bar";

export interface ChartSeriesStyle {
  /** Raw CSS custom-property name (e.g. `--status-success`), never the Tailwind `--color-*` alias. */
  token: string;
  /** SVG stroke-dasharray; "" = solid. Only meaningful for `mark: "line"`. */
  dashArray: string;
  mark: ChartSeriesMark;
  /** Recharts `name` — what the legend and tooltip show. */
  label: string;
}

/**
 * Single source of every analytics chart series' color, dash and label; each entry's per-theme
 * separation is gated by chart-series-distinguishable.test.ts, so add new series here, not inline.
 * See docs/decisions/2026-09-25---02-chart-series-style-registry.md.
 */
export const CHART_SERIES_STYLES = {
  runTrend: {
    completed: { token: "--status-success", dashArray: "", mark: "line", label: "Completed" },
    failed: { token: "--status-error", dashArray: "2 3", mark: "line", label: "Failed" },
    total: { token: "--chart-reference", dashArray: "6 4", mark: "line", label: "Total" },
  },
  bottleneck: {
    avg: { token: "--chart-4", dashArray: "", mark: "bar", label: "Avg" },
    p95: { token: "--chart-2", dashArray: "", mark: "bar", label: "P95" },
  },
  roadmapThroughput: {
    done: { token: "--status-success", dashArray: "", mark: "bar", label: "Done" },
  },
} as const satisfies Record<string, Record<string, ChartSeriesStyle>>;

/** `var(<token>)`, for a component's stroke/fill prop. */
export function seriesColor(style: ChartSeriesStyle): string {
  return `var(${style.token})`;
}

/** Raw CSS custom-property names for chart text, the tier a chart is drawn on, and the tier its tooltip floats on. */
export const CHART_TEXT_TOKEN = "--foreground";
export const CHART_SURFACE_TOKEN = "--card";
// A tooltip floats, so it takes the overlay tier and shadow like every other floating surface.
export const CHART_TOOLTIP_TOKEN = "--popover";

// Recharts draws an axis line and tick marks in a fixed grey that no theme reaches, so charts turn them off.
/** Recharts `tick` prop for an `<XAxis>`/`<YAxis>` — ink text at any font size, instead of a fixed gray. */
export function chartTickProps(fontSize: number): { fontSize: number; fill: string } {
  return { fontSize, fill: `var(${CHART_TEXT_TOKEN})` };
}

/** Recharts `<Tooltip>` props: the overlay recipe with ink text, a washed cursor and no slide between points. */
export function chartTooltipProps(): {
  contentStyle: { backgroundColor: string; border: string; borderRadius: string; boxShadow: string; fontSize: string };
  itemStyle: { color: string };
  labelStyle: { color: string };
  cursor: { fill: string; stroke: string };
  isAnimationActive: false;
} {
  return {
    contentStyle: {
      backgroundColor: `var(${CHART_TOOLTIP_TOKEN})`,
      border: "none",
      borderRadius: "10px",
      boxShadow: "var(--elevation-overlay)",
      fontSize: "0.875rem",
    },
    itemStyle: { color: `var(${CHART_TEXT_TOKEN})` },
    labelStyle: { color: `var(${CHART_TEXT_TOKEN})` },
    // A bar's cursor is a band, so it takes no outline; a line chart overrides the stroke.
    cursor: { fill: "var(--wash)", stroke: "none" },
    // Arrow keys move the tooltip, and a keyboard action never animates.
    isAnimationActive: false,
  };
}

/**
 * Omits the key for a solid series: Recharts' legend icon tests `'strokeDasharray' in payload`,
 * so an explicit `undefined` would render a literal `stroke-dasharray="undefined"`.
 */
export function seriesDashProps(style: ChartSeriesStyle): { strokeDasharray?: string } {
  return style.dashArray === "" ? {} : { strokeDasharray: style.dashArray };
}
