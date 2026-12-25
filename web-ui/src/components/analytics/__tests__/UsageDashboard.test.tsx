import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import { renderWithProviders } from "@/__tests__/test-utils";
import UsageDashboard from "@/components/analytics/UsageDashboard";

vi.mock("@/hooks/useCurrentOrg", () => ({
  useCurrentOrg: () => "org-123",
}));

vi.mock("@/hooks/useUsage", () => ({
  useUsageSummary: vi.fn(),
}));

import { useUsageSummary } from "@/hooks/useUsage";

const mockUseUsageSummary = useUsageSummary as ReturnType<typeof vi.fn>;

const defaultUsageData = {
  organizationId: "org-123",
  concurrentRuns: { current: 3, limit: 10 },
  repos: { current: 2, limit: 25 },
  monthlyRuns: { current: 42, limit: 500, periodStart: "2026-04-01T00:00:00Z" },
  monthlyNodeExecutions: { current: 387, limit: 5000, periodStart: "2026-04-01T00:00:00Z" },
  k8sAggregate: {
    totalCpuAllocated: "24",
    maxCpuPerOrg: "32",
    totalMemoryAllocated: "66Gi",
    maxMemoryPerOrg: "64Gi",
    enforced: false,
  },
};

describe("UsageDashboard", () => {
  beforeEach(() => {
    mockUseUsageSummary.mockReset();
  });

  it("renders nothing for a build that serves no usage", () => {
    mockUseUsageSummary.mockReturnValue({ data: null, isLoading: false, isError: false });
    const { container } = renderWithProviders(<UsageDashboard />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders all four usage metrics", () => {
    mockUseUsageSummary.mockReturnValue({ data: defaultUsageData, isLoading: false, error: null });
    renderWithProviders(<UsageDashboard />);

    expect(screen.getByText("Resource Usage")).toBeInTheDocument();
    expect(screen.getByText("Concurrent Runs")).toBeInTheDocument();
    expect(screen.getByText("Repositories")).toBeInTheDocument();
    expect(screen.getByText("Monthly Runs")).toBeInTheDocument();
    expect(screen.getByText("Monthly Executions")).toBeInTheDocument();
  });

  it("quotas are meters on the sheet, with no box", () => {
    mockUseUsageSummary.mockReturnValue({ data: defaultUsageData, isLoading: false, error: null });
    const { container } = renderWithProviders(<UsageDashboard />);

    const quota = screen.getByTestId("quota-concurrent-runs");
    expect(quota.closest('[data-slot="card"]')).toBeNull();
    expect(container.querySelector('[data-slot="card"]')).toBeNull();
  });

  it("displays current/limit values correctly", () => {
    mockUseUsageSummary.mockReturnValue({ data: defaultUsageData, isLoading: false, error: null });
    renderWithProviders(<UsageDashboard />);

    // Check concurrent runs values
    const concurrentRunsCard = screen.getByTestId("quota-concurrent-runs");
    expect(concurrentRunsCard).toHaveTextContent("3");
    expect(concurrentRunsCard).toHaveTextContent("/ 10");
  });

  it("shows warning badge when usage exceeds 80%", () => {
    const highUsage = {
      ...defaultUsageData,
      concurrentRuns: { current: 9, limit: 10 },
    };
    mockUseUsageSummary.mockReturnValue({ data: highUsage, isLoading: false, error: null });
    renderWithProviders(<UsageDashboard />);

    expect(screen.getAllByText("Critical").length).toBeGreaterThanOrEqual(1);
  });

  it("shows warning badge at 80% usage", () => {
    const warningUsage = {
      ...defaultUsageData,
      repos: { current: 21, limit: 25 },
    };
    mockUseUsageSummary.mockReturnValue({ data: warningUsage, isLoading: false, error: null });
    renderWithProviders(<UsageDashboard />);

    expect(screen.getByText("Warning")).toBeInTheDocument();
  });

  it("handles loading state", () => {
    mockUseUsageSummary.mockReturnValue({ data: undefined, isLoading: true, error: null });
    renderWithProviders(<UsageDashboard />);

    // Should not render any metric titles when loading
    expect(screen.queryByText("Concurrent Runs")).not.toBeInTheDocument();
  });

  it("handles error state", () => {
    mockUseUsageSummary.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("fail"),
    });
    renderWithProviders(<UsageDashboard />);

    expect(screen.getByText("Failed to load usage data.")).toBeInTheDocument();
  });

  it("Retry on a failed usage load refetches", () => {
    const refetch = vi.fn();
    mockUseUsageSummary.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("fail"),
      refetch,
    });
    renderWithProviders(<UsageDashboard />);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("a near-limit quota carries a tone pill with its dot", () => {
    mockUseUsageSummary.mockReturnValue({
      data: {
        ...defaultUsageData,
        concurrentRuns: { current: 9, limit: 10 },
        repos: { current: 21, limit: 25 },
      },
      isLoading: false,
      error: null,
    });
    renderWithProviders(<UsageDashboard />);

    const critical = within(screen.getByTestId("quota-concurrent-runs")).getByTestId("usage-quota-chip");
    expect(critical).toHaveAttribute("data-slot", "badge");
    expect(critical).toHaveClass("bg-tint-status-error", "before:bg-status-error");
    expect(critical).toHaveTextContent("Critical");

    const warning = within(screen.getByTestId("quota-repositories")).getByTestId("usage-quota-chip");
    expect(warning).toHaveClass("bg-tint-status-warning", "before:bg-status-warning");
    expect(warning).toHaveTextContent("Warning");
  });

  it("Monitoring Only sits beside the Cluster Resources heading, not inside it", () => {
    mockUseUsageSummary.mockReturnValue({ data: defaultUsageData, isLoading: false, error: null });
    renderWithProviders(<UsageDashboard />);

    expect(screen.getByRole("heading", { level: 2, name: "Cluster Resources" })).toBeInTheDocument();
    expect(screen.getByText("Monitoring Only")).toBeVisible();
  });

  it("the two sections rise together at the given index", () => {
    mockUseUsageSummary.mockReturnValue({ data: defaultUsageData, isLoading: false, error: null });
    renderWithProviders(<UsageDashboard enterIndex={6} />);

    expect(screen.getByTestId("analytics-usage").style.getPropertyValue("--enter-i")).toBe("6");
    expect(screen.getByTestId("analytics-cluster").style.getPropertyValue("--enter-i")).toBe("6");
  });

  it("keeps showing the cached usage when a poll fails", () => {
    mockUseUsageSummary.mockReturnValue({
      data: defaultUsageData,
      isLoading: false,
      isError: true,
      error: new Error("fail"),
    });
    renderWithProviders(<UsageDashboard />);

    expect(screen.queryByText("Failed to load usage data.")).not.toBeInTheDocument();
    expect(screen.getByText("Concurrent Runs")).toBeInTheDocument();
  });

  it("renders cluster resources section", () => {
    mockUseUsageSummary.mockReturnValue({ data: defaultUsageData, isLoading: false, error: null });
    renderWithProviders(<UsageDashboard />);

    expect(screen.getByText("Cluster Resources")).toBeInTheDocument();
    expect(screen.getByText("CPU (cores)")).toBeInTheDocument();
    expect(screen.getByText("Memory")).toBeInTheDocument();
  });

  it("shows error when k8sAggregate is absent", () => {
    const { k8sAggregate: _, ...noAggregate } = defaultUsageData;
    mockUseUsageSummary.mockReturnValue({ data: noAggregate, isLoading: false, error: null });
    renderWithProviders(<UsageDashboard />);

    expect(screen.getByText("Cluster Resources")).toBeInTheDocument();
    expect(screen.getByText("Unable to reach cluster metrics")).toBeInTheDocument();
  });

  it("shows monitoring only badge when not enforced", () => {
    mockUseUsageSummary.mockReturnValue({ data: defaultUsageData, isLoading: false, error: null });
    renderWithProviders(<UsageDashboard />);

    expect(screen.getByText("Monitoring Only")).toBeInTheDocument();
  });

  it("shows warning for aggregate CPU at 80%+", () => {
    const highCpu = {
      ...defaultUsageData,
      k8sAggregate: { ...defaultUsageData.k8sAggregate, totalCpuAllocated: "28", maxCpuPerOrg: "32", enforced: true },
    };
    mockUseUsageSummary.mockReturnValue({ data: highCpu, isLoading: false, error: null });
    renderWithProviders(<UsageDashboard />);

    expect(screen.getAllByText("Warning").length).toBeGreaterThanOrEqual(1);
  });

  it("displays 'Unlimited' text for quota metrics when limit is -1 (system-tier sentinel)", () => {
    const unlimitedUsage = {
      ...defaultUsageData,
      concurrentRuns: { current: 3, limit: -1 },
    };
    mockUseUsageSummary.mockReturnValue({ data: unlimitedUsage, isLoading: false, error: null });
    renderWithProviders(<UsageDashboard />);

    const concurrentRunsCard = screen.getByTestId("quota-concurrent-runs");
    expect(concurrentRunsCard).toHaveTextContent("Unlimited");
    // Should NOT show a warning/critical badge for unlimited orgs
    expect(concurrentRunsCard).not.toHaveTextContent("Warning");
    expect(concurrentRunsCard).not.toHaveTextContent("Critical");
  });
});
