import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { AnalyticsSection, type SectionQuery } from "../AnalyticsSection";

const ready: SectionQuery = { isLoading: false, isError: false, data: { n: 1 } };

function renderSection(query: SectionQuery, extra: Partial<React.ComponentProps<typeof AnalyticsSection>> = {}) {
  return render(
    <AnalyticsSection
      title="Run Trend"
      data-testid="run-trend"
      query={query}
      error="Failed to load run trend."
      loading={<div data-testid="skeleton" />}
      {...extra}
    >
      <p>the chart</p>
    </AnalyticsSection>,
  );
}

describe("AnalyticsSection", () => {
  it("titles the section with an h2 label and carries its test id", () => {
    renderSection(ready);
    expect(screen.getByRole("heading", { level: 2, name: "Run Trend" })).toBeInTheDocument();
    const section = screen.getByTestId("run-trend");
    expect(section.tagName).toBe("SECTION");
    expect(section).toHaveAttribute("data-slot", "analytics-section");
  });

  it("loading shows the given skeleton; ready shows the children", () => {
    const { rerender } = renderSection({ isLoading: true, isError: false, data: undefined });
    expect(screen.getByTestId("skeleton")).toBeInTheDocument();
    expect(screen.queryByText("the chart")).not.toBeInTheDocument();
    rerender(
      <AnalyticsSection title="Run Trend" data-testid="run-trend" query={ready} error="x" loading={<div />}>
        <p>the chart</p>
      </AnalyticsSection>,
    );
    expect(screen.getByText("the chart")).toBeInTheDocument();
  });

  it("a failed load says so with Retry, under the section's own error id", () => {
    const refetch = vi.fn();
    renderSection({ isLoading: false, isError: true, data: undefined, refetch });
    expect(screen.getByTestId("run-trend-error")).toHaveTextContent("Failed to load run trend.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("a failed refetch keeps the children (guard: the error needs no cached data)", () => {
    renderSection({ isLoading: false, isError: true, data: { n: 1 } });
    expect(screen.getByText("the chart")).toBeInTheDocument();
    expect(screen.queryByTestId("run-trend-error")).not.toBeInTheDocument();
  });

  it("a section showing the previous period's data is busy", () => {
    const { container, rerender } = renderSection({ ...ready, isPlaceholderData: true });
    const body = () => container.querySelector("[data-slot=analytics-section-body]")!;
    expect(body()).toHaveAttribute("aria-busy", "true");
    rerender(
      <AnalyticsSection title="Run Trend" data-testid="run-trend" query={{ ...ready, isPlaceholderData: false }} error="x" loading={<div />}>
        <p>the chart</p>
      </AnalyticsSection>,
    );
    expect(body()).not.toHaveAttribute("aria-busy");
  });

  it("rises at its enter index; without one it does not", () => {
    const { unmount } = renderSection(ready, { enterIndex: 3 });
    const section = screen.getByTestId("run-trend");
    expect(section).toHaveClass("motion-enter");
    expect(section.style.getPropertyValue("--enter-i")).toBe("3");
    unmount();
    renderSection(ready);
    expect(screen.getByTestId("run-trend")).not.toHaveClass("motion-enter");
  });

  it("can shrink inside a grid track", () => {
    renderSection(ready);
    expect(screen.getByTestId("run-trend")).toHaveClass("min-w-0");
  });

  it("a badge sits beside the heading, outside its name", () => {
    renderSection(ready, { badge: <span>Monitoring Only</span> });
    expect(screen.getByRole("heading", { level: 2 })).toHaveAccessibleName("Run Trend");
    expect(screen.getByText("Monitoring Only")).toBeInTheDocument();
  });

  it("draws no box", () => {
    const { container } = renderSection(ready);
    expect(container.querySelector("[data-slot=card]")).toBeNull();
  });
});
