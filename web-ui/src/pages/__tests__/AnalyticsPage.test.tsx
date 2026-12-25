import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import AnalyticsPage from "@/pages/AnalyticsPage";

vi.mock("@/hooks/useCurrentOrg", () => ({
  useCurrentOrg: () => "org-123",
}));

vi.mock("@/hooks/useUsage", () => ({
  useUsageSummary: vi.fn(() => ({
    data: {
      organizationId: "org-123",
      concurrentRuns: { current: 3, limit: 10 },
      repos: { current: 2, limit: 25 },
      monthlyRuns: { current: 99, limit: 500, periodStart: "2026-04-01T00:00:00Z" },
      monthlyNodeExecutions: { current: 387, limit: 5000, periodStart: "2026-04-01T00:00:00Z" },
    },
    isLoading: false,
    error: null,
  })),
}));

vi.mock("@/hooks/useAnalytics", () => ({
  useAnalyticsOverview: vi.fn(),
  useRunTrend: vi.fn(),
  useTemplateAnalytics: vi.fn(),
  useNodeAnalytics: vi.fn(),
  useBottlenecks: vi.fn(),
  useRoadmapStatusCounts: vi.fn(),
  useRoadmapThroughput: vi.fn(),
}));

import {
  useAnalyticsOverview,
  useRunTrend,
  useTemplateAnalytics,
  useNodeAnalytics,
  useBottlenecks,
  useRoadmapStatusCounts,
  useRoadmapThroughput,
} from "@/hooks/useAnalytics";

const mockOverview = useAnalyticsOverview as ReturnType<typeof vi.fn>;
const mockRunTrend = useRunTrend as ReturnType<typeof vi.fn>;
const mockTemplateAnalytics = useTemplateAnalytics as ReturnType<typeof vi.fn>;
const mockNodeAnalytics = useNodeAnalytics as ReturnType<typeof vi.fn>;
const mockBottlenecks = useBottlenecks as ReturnType<typeof vi.fn>;
const mockRoadmapStatusCounts = useRoadmapStatusCounts as ReturnType<typeof vi.fn>;
const mockRoadmapThroughput = useRoadmapThroughput as ReturnType<typeof vi.fn>;

function ok(data: unknown, extra: Record<string, unknown> = {}) {
  return { data, isLoading: false, isError: false, isPlaceholderData: false, refetch: vi.fn(), ...extra };
}

const OVERVIEW = {
  totalRuns: 42,
  completedRuns: 35,
  failedRuns: 5,
  successRate: 83.33,
  avgDurationSeconds: 120.5,
  p50DurationSeconds: 100.0,
  p95DurationSeconds: 300.0,
};

function setupMocks(overrides?: {
  overview?: Record<string, unknown>;
  trend?: Record<string, unknown>;
  templates?: Record<string, unknown>;
  nodes?: Record<string, unknown>;
  bottlenecks?: Record<string, unknown>;
  statusCounts?: Record<string, unknown>;
  throughput?: Record<string, unknown>;
}) {
  mockOverview.mockReturnValue(ok(overrides?.overview ?? OVERVIEW));
  mockRunTrend.mockReturnValue(ok(overrides?.trend ?? { points: [] }));
  mockTemplateAnalytics.mockReturnValue(ok(overrides?.templates ?? { templates: [] }));
  mockNodeAnalytics.mockReturnValue(ok(overrides?.nodes ?? { nodes: [] }));
  mockBottlenecks.mockReturnValue(ok(overrides?.bottlenecks ?? { bottlenecks: [] }));
  mockRoadmapStatusCounts.mockReturnValue(ok(overrides?.statusCounts ?? { total: 0, statuses: [] }));
  mockRoadmapThroughput.mockReturnValue(ok(overrides?.throughput ?? { points: [] }));
}

function renderPage() {
  return renderWithProviders(<AnalyticsPage />, { initialEntries: ["/analytics"] });
}

const enterIndex = (el: HTMLElement | null) => el?.style.getPropertyValue("--enter-i");

describe("AnalyticsPage", () => {
  beforeEach(() => {
    for (const m of [
      mockOverview,
      mockRunTrend,
      mockTemplateAnalytics,
      mockNodeAnalytics,
      mockBottlenecks,
      mockRoadmapStatusCounts,
      mockRoadmapThroughput,
    ]) {
      m.mockReset();
    }
    fireEvent.pointerDown(document);
  });

  it("renders the page title as the one h1", () => {
    setupMocks();
    renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Analytics" })).toBeInTheDocument();
  });

  it("the run overview is one row of numbers, with the completed share beside its count", () => {
    setupMocks();
    const { container } = renderPage();
    const overview = screen.getByTestId("analytics-overview");
    expect(overview.tagName).toBe("DL");
    expect(screen.getByTestId("analytics-stat-runs")).toHaveTextContent("42");
    expect(screen.getByTestId("analytics-stat-completed").querySelector("dd")!.textContent).toContain("35 83.3%");
    expect(screen.getByTestId("analytics-stat-failed")).toHaveTextContent("5");
    expect(screen.queryByText("Success Rate")).not.toBeInTheDocument();
    expect(screen.queryByText("Total Runs")).not.toBeInTheDocument();
    expect(overview.querySelector('[data-slot="card"]')).toBeNull();
    expect(container.querySelector('[data-testid="analytics-overview-section"] [data-slot="card"]')).toBeNull();
  });

  it("the period options sit on the toolbar row, in short words", () => {
    setupMocks();
    renderPage();
    const group = screen.getByRole("group", { name: "Time period" });
    expect(group.closest('[data-slot="page-header-toolbar"]')).not.toBeNull();
    for (const label of ["24 hours", "7 days", "30 days", "90 days"]) {
      expect(within(group).getByRole("button", { name: label })).toBeInTheDocument();
    }
    expect(within(group).getByRole("button", { name: "30 days" })).toHaveAttribute("aria-pressed", "true");
    expect(within(group).getByRole("button", { name: "7 days" })).toHaveAttribute("title", "Last 7 days");
  });

  it("switches period when a button is clicked", async () => {
    setupMocks();
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole("button", { name: "7 days" }));

    expect(mockOverview).toHaveBeenCalledWith("7d");
  });

  it("sections read in order, with resource usage last", () => {
    setupMocks();
    renderPage();
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual([
      "Run Trend",
      "Templates",
      "Bottlenecks",
      "Node Executions",
      "Tasks right now",
      "Task Throughput",
      "Resource Usage",
      "Cluster Resources",
    ]);
  });

  it("shows loading skeletons, and no numbers, while data is loading", () => {
    for (const m of [
      mockOverview,
      mockRunTrend,
      mockTemplateAnalytics,
      mockNodeAnalytics,
      mockBottlenecks,
      mockRoadmapStatusCounts,
      mockRoadmapThroughput,
    ]) {
      m.mockReturnValue({ data: undefined, isLoading: true, isError: false, isPlaceholderData: false, refetch: vi.fn() });
    }

    const { container } = renderPage();

    expect(screen.getByRole("heading", { level: 1, name: "Analytics" })).toBeInTheDocument();
    expect(screen.queryByTestId("analytics-stat-runs")).not.toBeInTheDocument();
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
  });

  it("renders template table with data", () => {
    setupMocks({
      templates: {
        templates: [
          { templateName: "My Template", runCount: 10, completedCount: 8, failedCount: 1, successRate: 80.0 },
        ],
      },
    });
    renderPage();
    expect(screen.getByText("My Template")).toBeInTheDocument();
    expect(screen.getByText("80.0%")).toBeInTheDocument();
  });

  it("renders empty state messages when no data", () => {
    setupMocks();
    renderPage();
    expect(screen.getByText("No run data for this period")).toBeInTheDocument();
    expect(screen.getByText("No template data for this period")).toBeInTheDocument();
    expect(screen.getByText("No bottleneck data for this period")).toBeInTheDocument();
    expect(screen.getByText("No node execution data for this period")).toBeInTheDocument();
  });

  it("formats duration values correctly", () => {
    setupMocks({
      overview: {
        totalRuns: 1,
        completedRuns: 1,
        failedRuns: 0,
        successRate: 100.0,
        avgDurationSeconds: 45,
        p50DurationSeconds: 90,
        p95DurationSeconds: 7200,
      },
    });
    renderPage();
    expect(screen.getByText("45s")).toBeInTheDocument();
    expect(screen.getByText("1.5m")).toBeInTheDocument();
    expect(screen.getByText("2.0h")).toBeInTheDocument();
  });

  it("each section can shrink inside its grid track", () => {
    setupMocks();
    renderPage();
    for (const id of ["analytics-templates", "analytics-bottlenecks", "analytics-tasks-now", "analytics-throughput"]) {
      expect(screen.getByTestId(id)).toHaveClass("min-w-0");
    }
  });

  it("a failed section says so with Retry, and the rest of the page still shows", () => {
    setupMocks();
    const refetch = vi.fn();
    mockRunTrend.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      isPlaceholderData: false,
      refetch,
    });
    renderPage();

    const error = screen.getByTestId("analytics-run-trend-error");
    expect(error).toHaveTextContent("Failed to load the run trend.");
    fireEvent.click(within(error).getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(screen.getByText("No template data for this period")).toBeInTheDocument();
  });

  it("a failed refetch keeps a section's numbers (guard)", () => {
    setupMocks();
    mockOverview.mockReturnValue(ok(OVERVIEW, { isError: true }));
    renderPage();

    expect(screen.getByTestId("analytics-stat-runs")).toHaveTextContent("42");
    expect(screen.queryByTestId("analytics-overview-error")).not.toBeInTheDocument();
  });

  it("a failed overview says so with Retry", () => {
    setupMocks();
    mockOverview.mockReturnValue(ok(undefined, { isError: true }));
    renderPage();

    expect(screen.getByTestId("analytics-overview-error")).toHaveTextContent("Failed to load the run overview.");
  });

  it("a section showing the previous period's numbers is marked busy", () => {
    setupMocks();
    mockRunTrend.mockReturnValue(ok({ points: [] }, { isPlaceholderData: true }));
    renderPage();

    const body = screen.getByTestId("analytics-run-trend").querySelector('[data-slot="analytics-section-body"]');
    expect(body).toHaveAttribute("aria-busy", "true");
    const other = screen.getByTestId("analytics-nodes").querySelector('[data-slot="analytics-section-body"]');
    expect(other).not.toHaveAttribute("aria-busy");
  });

  it("the toolbar status region is mounted and empty while no section is stale", () => {
    setupMocks();
    renderPage();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("the status region that announces Updating… is the one already mounted", () => {
    setupMocks();
    const { rerender } = renderPage();
    const region = screen.getByRole("status");

    mockBottlenecks.mockReturnValue(ok({ bottlenecks: [] }, { isPlaceholderData: true }));
    rerender(<AnalyticsPage />);

    expect(screen.getByRole("status")).toBe(region);
    expect(region).toHaveTextContent("Updating…");
    expect(region.closest('[data-slot="page-header-toolbar"]')).not.toBeNull();
  });

  it.each([
    ["overview", mockOverview, OVERVIEW],
    ["run trend", mockRunTrend, { points: [] }],
    ["templates", mockTemplateAnalytics, { templates: [] }],
    ["nodes", mockNodeAnalytics, { nodes: [] }],
    ["bottlenecks", mockBottlenecks, { bottlenecks: [] }],
    ["throughput", mockRoadmapThroughput, { points: [] }],
  ])("while %s shows the previous period, the toolbar says Updating…", (_name, mock, data) => {
    setupMocks();
    mock.mockReturnValue(ok(data, { isPlaceholderData: true }));
    renderPage();
    expect(screen.getByRole("status")).toHaveTextContent("Updating…");
  });

  it("tasks right now takes no period, so it never raises Updating…", () => {
    setupMocks();
    mockRoadmapStatusCounts.mockReturnValue(ok({ total: 0, statuses: [] }, { isPlaceholderData: true }));
    renderPage();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("the page draws no box", () => {
    setupMocks({
      templates: {
        templates: [{ templateName: "T", runCount: 1, completedCount: 1, failedCount: 0, successRate: 100 }],
      },
    });
    const { container } = renderPage();
    expect(container.querySelectorAll('[data-slot="card"]')).toHaveLength(0);
  });

  it("tasks right now is the status snapshot, not tied to the period (guard)", () => {
    setupMocks({
      statusCounts: {
        total: 55,
        statuses: [
          { status: "backlog", count: 12 },
          { status: "in_progress", count: 3 },
          { status: "done", count: 40 },
        ],
      },
    });
    renderPage();

    expect(mockRoadmapStatusCounts).toHaveBeenCalledWith();
    expect(screen.getByTestId("analytics-stat-in-progress")).toHaveTextContent("In Progress");
    expect(screen.getByTestId("analytics-stat-in-progress")).toHaveTextContent("3");
    expect(screen.getByTestId("analytics-stat-backlog")).toHaveTextContent("12");
    expect(screen.getByTestId("analytics-stat-done")).toHaveTextContent("40");
  });

  it("node labels read in words", () => {
    setupMocks({
      nodes: {
        nodes: [{ label: "approve_plan", executionCount: 3, completedCount: 2, failedCount: 1, successRate: 66.7 }],
      },
    });
    renderPage();

    expect(within(screen.getByTestId("analytics-nodes")).getByText("Approve Plan")).toBeInTheDocument();
  });

  it("the analytics tables keep one header rule and no row rules", () => {
    setupMocks({
      templates: {
        templates: [
          { templateName: "A", runCount: 1, completedCount: 1, failedCount: 0, successRate: 100 },
          { templateName: "B", runCount: 2, completedCount: 1, failedCount: 1, successRate: 50 },
        ],
      },
    });
    renderPage();

    const section = screen.getByTestId("analytics-templates");
    expect(section.querySelector('[data-slot="table"]')).not.toBeNull();
    const rows = [...section.querySelectorAll("tbody tr")];
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.className).not.toMatch(/\bborder-b\b/);
  });

  it("the page rises: the header at 0, the overview at 2, sections from 3", () => {
    setupMocks();
    renderPage();

    expect(enterIndex(document.querySelector('[data-slot="page-header"]'))).toBe("0");
    expect(enterIndex(screen.getByTestId("analytics-overview-section"))).toBe("2");
    expect(enterIndex(screen.getByTestId("analytics-run-trend"))).toBe("3");
    expect(enterIndex(screen.getByTestId("analytics-templates").parentElement)).toBe("4");
    expect(enterIndex(screen.getByTestId("analytics-nodes"))).toBe("5");
    expect(enterIndex(screen.getByTestId("analytics-tasks-now").parentElement)).toBe("6");
  });

  it("loading then loaded keeps one mounted page (guard)", () => {
    mockOverview.mockReturnValue({ data: undefined, isLoading: true, isError: false, refetch: vi.fn() });
    for (const m of [
      mockRunTrend,
      mockTemplateAnalytics,
      mockNodeAnalytics,
      mockBottlenecks,
      mockRoadmapStatusCounts,
      mockRoadmapThroughput,
    ]) {
      m.mockReturnValue({ data: undefined, isLoading: true, isError: false, refetch: vi.fn() });
    }
    const { rerender } = renderPage();
    const shell = document.querySelector('[data-slot="page-shell"]');
    expect(shell).toHaveAttribute("data-page-enter", "rise");

    setupMocks();
    rerender(<AnalyticsPage />);

    expect(document.querySelector('[data-slot="page-shell"]')).toBe(shell);
    expect(screen.getByTestId("analytics-stat-runs")).toBeInTheDocument();
  });
});
