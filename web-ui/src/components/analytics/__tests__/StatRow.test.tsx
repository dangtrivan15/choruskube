import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { StatRow, StatRowSkeleton, type Stat } from "../StatRow";

const stats: Stat[] = [
  { key: "runs", label: "Runs", value: 42, "data-testid": "stat-runs" },
  { key: "completed", label: "Completed", value: 35, detail: "83.3%", "data-testid": "stat-completed" },
  { key: "failed", label: "Failed", value: 7 },
];

describe("StatRow", () => {
  it("each stat reads as its label, then its value and detail, as one sentence", () => {
    render(<StatRow stats={stats} columns={3} aria-label="Run totals" />);
    const dd = screen.getByTestId("stat-completed").querySelector("dd")!;
    expect(dd.textContent).toBe("35 83.3%");
    expect(screen.getByTestId("stat-completed").querySelector("dt")).toHaveTextContent("Completed");
  });

  it("six stats sit two to a row on a phone and six from lg; three stay three", () => {
    const { container, rerender } = render(<StatRow stats={stats} columns={6} aria-label="Run totals" />);
    expect(container.querySelector("dl")).toHaveClass("grid-cols-2", "sm:grid-cols-3", "lg:grid-cols-6");
    rerender(<StatRow stats={stats} columns={3} aria-label="Run totals" />);
    expect(container.querySelector("dl")).toHaveClass("grid-cols-3");
    expect(container.querySelector("dl")).not.toHaveClass("lg:grid-cols-6");
  });

  it("a stat carries its own test id, and the list its name", () => {
    const { container } = render(<StatRow stats={stats} columns={3} aria-label="Run totals" data-testid="overview" />);
    expect(container.querySelector("dl")).toHaveAttribute("aria-label", "Run totals");
    expect(screen.getByTestId("overview")).toBeInTheDocument();
    expect(screen.getByTestId("stat-runs")).toHaveTextContent("Runs42");
  });

  it("the skeleton keeps the grid", () => {
    const { container } = render(<StatRowSkeleton count={6} columns={6} />);
    const grid = container.firstElementChild!;
    expect(grid).toHaveClass("grid", "grid-cols-2", "lg:grid-cols-6");
    expect(grid.children).toHaveLength(6);
  });
});
