import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { OverviewStats } from "../OverviewStats";
import type { AnalyticsOverviewResponse } from "@/lib/types";

const data: AnalyticsOverviewResponse = {
  totalRuns: 42,
  completedRuns: 35,
  failedRuns: 5,
  successRate: 83.33,
  avgDurationSeconds: 120.5,
  p50DurationSeconds: 100,
  p95DurationSeconds: 300,
};

const base = { isLoading: false, isError: false, isPlaceholderData: false, refetch: vi.fn() };

describe("OverviewStats", () => {
  it("a missing duration reads as a dash", () => {
    render(<OverviewStats query={{ ...base, data: { ...data, avgDurationSeconds: null } }} enterIndex={2} />);
    expect(screen.getByTestId("analytics-stat-avg")).toHaveTextContent("-");
  });

  it("a failed load says so with Retry", () => {
    const refetch = vi.fn();
    render(<OverviewStats query={{ ...base, isError: true, data: undefined, refetch }} enterIndex={2} />);

    expect(screen.getByTestId("analytics-overview-error")).toHaveTextContent("Failed to load the run overview.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("is busy, and not dimmed, while showing the previous period", () => {
    const { rerender } = render(<OverviewStats query={{ ...base, data }} enterIndex={2} />);
    const body = () => screen.getByTestId("analytics-overview-section").querySelector("[aria-busy]");
    expect(body()).toBeNull();

    rerender(<OverviewStats query={{ ...base, isPlaceholderData: true, data }} enterIndex={2} />);
    expect(body()).toHaveAttribute("aria-busy", "true");
    expect(screen.getByTestId("analytics-overview-section").innerHTML).not.toMatch(/opacity-/);
  });

  it("is a named region that rises at its index", () => {
    render(<OverviewStats query={{ ...base, data }} enterIndex={2} />);
    const section = screen.getByTestId("analytics-overview-section");
    expect(section).toHaveAttribute("aria-label", "Run overview");
    expect(section).toHaveClass("motion-enter", "min-w-0");
    expect(section.style.getPropertyValue("--enter-i")).toBe("2");
    expect(screen.getByTestId("analytics-overview")).not.toHaveAttribute("aria-label");
  });
});
