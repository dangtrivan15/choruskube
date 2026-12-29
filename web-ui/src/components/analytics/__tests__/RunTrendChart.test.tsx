import { describe, it, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/__tests__/test-utils";
import RunTrendChart from "@/components/analytics/RunTrendChart";
import type { RunTrendPoint } from "@/lib/types";

// Records what the chart hands Recharts; happy-dom measures 0, so the real chart draws nothing to read.
const seen = vi.hoisted(() => ({} as Record<string, Record<string, unknown>>));
const renders = vi.hoisted(() => ({} as Record<string, number>));
vi.mock("recharts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("recharts")>();
  const record = (name: string) =>
    function Recorder(props: Record<string, unknown>) {
      seen[name] = props;
      renders[name] = (renders[name] ?? 0) + 1;
      return <>{props.children as React.ReactNode}</>;
    };
  return { ...actual, ResponsiveContainer: record("ResponsiveContainer"), AreaChart: record("AreaChart"), Tooltip: record("Tooltip") };
});

function makePoint(overrides: Partial<RunTrendPoint> = {}): RunTrendPoint {
  return {
    date: "2026-01-05",
    total: 4,
    completed: 4,
    failed: 0,
    ...overrides,
  };
}

describe("RunTrendChart", () => {
  it("renders empty-state message when no points are provided", () => {
    renderWithProviders(<RunTrendChart points={[]} />);
    expect(screen.getByText("No run data for this period")).toBeInTheDocument();
  });

  it("the empty copy is the shared inline empty state at the chart's height", () => {
    renderWithProviders(<RunTrendChart points={[]} />);
    const copy = screen.getByText("No run data for this period");
    expect(copy.tagName).toBe("P");
    expect(copy).toHaveClass("text-muted-foreground", "h-64");
  });

  it("renders without throwing for a 3-point dataset (smoke test)", () => {
    const points: RunTrendPoint[] = [
      makePoint({ date: "2026-01-05", total: 4, completed: 4, failed: 0 }),
      makePoint({ date: "2026-01-06", total: 6, completed: 3, failed: 3 }),
      makePoint({ date: "2026-01-07", total: 5, completed: 5, failed: 0 }),
    ];

    expect(() => renderWithProviders(<RunTrendChart points={points} />)).not.toThrow();

    expect(screen.queryByText("No run data for this period")).not.toBeInTheDocument();
    expect(screen.getByTestId("run-trend-chart")).toBeInTheDocument();
  });

  it("the hover cursor is a wash line, with no band fill", () => {
    renderWithProviders(<RunTrendChart points={[makePoint()]} />);

    expect(seen.Tooltip.cursor).toEqual({ stroke: "var(--wash-strong)" });
  });

  it("skips re-rendering Recharts when the parent re-renders with the same points", () => {
    const points = [makePoint()];
    const { rerender } = renderWithProviders(<RunTrendChart points={points} />);
    const before = renders.AreaChart;

    rerender(<RunTrendChart points={points} />);
    expect(renders.AreaChart).toBe(before);

    rerender(<RunTrendChart points={[...points]} />);
    expect(renders.AreaChart).toBe(before + 1);
  });
});
