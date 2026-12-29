import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/__tests__/test-utils";
import BottleneckChart from "@/components/analytics/BottleneckChart";
import type { BottleneckNode } from "@/lib/types";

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
  return {
    ...actual,
    ResponsiveContainer: record("ResponsiveContainer"),
    BarChart: record("BarChart"),
    XAxis: record("XAxis"),
    Tooltip: record("Tooltip"),
  };
});

function makeBottleneck(overrides: Partial<BottleneckNode> = {}): BottleneckNode {
  return {
    label: "node-a",
    avgDurationSeconds: 45,
    p50DurationSeconds: 40,
    p95DurationSeconds: 120,
    sampleSize: 12,
    ...overrides,
  };
}

describe("BottleneckChart", () => {
  it("renders empty-state message when no bottlenecks are provided", () => {
    renderWithProviders(<BottleneckChart bottlenecks={[]} />);
    expect(
      screen.getByText("No bottleneck data for this period"),
    ).toBeInTheDocument();
  });

  it("the empty copy is the shared inline empty state at the chart's height", () => {
    renderWithProviders(<BottleneckChart bottlenecks={[]} />);
    const copy = screen.getByText("No bottleneck data for this period");
    expect(copy.tagName).toBe("P");
    expect(copy).toHaveClass("text-muted-foreground", "h-72");
  });

  it("wraps the chart in an h-72 w-full container so it survives narrow grid items", () => {
    const { container } = renderWithProviders(
      <BottleneckChart bottlenecks={[makeBottleneck()]} />,
    );

    const wrapper = container.querySelector(".h-72");
    expect(wrapper).not.toBeNull();
    expect(wrapper?.className).toContain("w-full");
  });

  it("renders without throwing for a 10-row dataset (smoke test)", () => {
    const data: BottleneckNode[] = Array.from({ length: 10 }, (_, i) =>
      makeBottleneck({
        label: `node-${i}`,
        avgDurationSeconds: (i + 1) * 10,
        p50DurationSeconds: (i + 1) * 8,
        p95DurationSeconds: (i + 1) * 30,
        sampleSize: i + 1,
      }),
    );

    expect(() =>
      renderWithProviders(<BottleneckChart bottlenecks={data} />),
    ).not.toThrow();

    // Empty-state copy should not render once we have data.
    expect(
      screen.queryByText("No bottleneck data for this period"),
    ).not.toBeInTheDocument();
  });

  describe("what it hands the chart", () => {
    beforeEach(() => {
      for (const key of Object.keys(seen)) delete seen[key];
    });

    it("rows are the ten slowest, each named in words", () => {
      const data = Array.from({ length: 12 }, (_, i) =>
        makeBottleneck({ label: i === 0 ? "approve_spec_and_plan" : `node_${i}` }),
      );
      renderWithProviders(<BottleneckChart bottlenecks={data} />);

      const rows = seen.BarChart.data as BottleneckNode[];
      expect(rows).toHaveLength(10);
      expect(rows[0].label).toBe("Approve Spec And Plan");
    });

    it("durations read through the shared formatter, on the axis and in the tooltip", () => {
      renderWithProviders(<BottleneckChart bottlenecks={[makeBottleneck()]} />);

      const tooltip = seen.Tooltip.formatter as (value: unknown) => string;
      const axis = seen.XAxis.tickFormatter as (value: number) => string;
      expect(tooltip(125)).toBe("2.1m");
      expect(tooltip(7200)).toBe("2.0h");
      expect(axis(45)).toBe("45s");
    });
  });

  it("skips re-rendering Recharts when the parent re-renders with the same bottlenecks", () => {
    const bottlenecks = [makeBottleneck()];
    const { rerender } = renderWithProviders(<BottleneckChart bottlenecks={bottlenecks} />);
    const before = renders.BarChart;

    rerender(<BottleneckChart bottlenecks={bottlenecks} />);
    expect(renders.BarChart).toBe(before);

    rerender(<BottleneckChart bottlenecks={[...bottlenecks]} />);
    expect(renders.BarChart).toBe(before + 1);
  });
});
