import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/__tests__/test-utils";
import UsageAttention from "@/components/analytics/UsageAttention";

vi.mock("@/hooks/useCurrentOrg", () => ({
  useCurrentOrg: () => "org-123",
}));

vi.mock("@/hooks/useUsage", () => ({
  useUsageSummary: vi.fn(),
}));

import { useUsageSummary } from "@/hooks/useUsage";

const mockUseUsageSummary = useUsageSummary as ReturnType<typeof vi.fn>;

const usage = {
  organizationId: "org-123",
  concurrentRuns: { current: 3, limit: 10 },
  repos: { current: 2, limit: 25 },
  monthlyRuns: { current: 42, limit: 500, periodStart: "2026-04-01T00:00:00Z" },
  monthlyNodeExecutions: { current: 387, limit: 5000, periodStart: "2026-04-01T00:00:00Z" },
};

function serve(data: unknown, extra: Record<string, unknown> = {}) {
  mockUseUsageSummary.mockReturnValue({ data, isLoading: false, error: null, ...extra });
}

describe("UsageAttention", () => {
  beforeEach(() => {
    mockUseUsageSummary.mockReset();
  });

  it("names every quota at 80% or more in one sentence, in error tone when one is at 90%", () => {
    serve({
      ...usage,
      monthlyRuns: { current: 85, limit: 100, periodStart: "2026-04-01T00:00:00Z" },
      monthlyNodeExecutions: { current: 95, limit: 100, periodStart: "2026-04-01T00:00:00Z" },
    });
    renderWithProviders(<UsageAttention enterIndex={1} />);

    const root = screen.getByTestId("analytics-usage-attention");
    expect(root).toHaveTextContent("Usage near its limit");
    expect(root).toHaveTextContent(
      "Monthly Runs at 85% (85 of 100) · Monthly Executions at 95% (95 of 100)",
    );
    expect(root.querySelector("[data-tone]")).toHaveAttribute("data-tone", "error");
    expect(root.style.getPropertyValue("--enter-i")).toBe("1");
    expect(root).toHaveClass("motion-enter");
  });

  it("only warnings take the warning tone", () => {
    serve({ ...usage, repos: { current: 21, limit: 25 } });
    renderWithProviders(<UsageAttention enterIndex={1} />);

    expect(screen.getByTestId("analytics-usage-attention").querySelector("[data-tone]")).toHaveAttribute(
      "data-tone",
      "warning",
    );
    expect(screen.getByTestId("analytics-usage-attention")).toHaveTextContent("Repositories at 84% (21 of 25)");
  });

  it("a cluster quota counts too, with memory in its own units", () => {
    serve({
      ...usage,
      k8sAggregate: {
        totalCpuAllocated: "24",
        maxCpuPerOrg: "32",
        totalMemoryAllocated: "66Gi",
        maxMemoryPerOrg: "64Gi",
        enforced: false,
      },
    });
    renderWithProviders(<UsageAttention enterIndex={1} />);

    expect(screen.getByTestId("analytics-usage-attention")).toHaveTextContent("Memory at 100% (66Gi of 64Gi)");
  });

  it("shows no chip of its own", () => {
    serve({ ...usage, repos: { current: 21, limit: 25 } });
    renderWithProviders(<UsageAttention enterIndex={1} />);

    expect(screen.queryByTestId("usage-quota-chip")).toBeNull();
  });

  it("nothing under 80%", () => {
    serve(usage);
    const { container } = renderWithProviders(<UsageAttention enterIndex={1} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("nothing for an unlimited quota", () => {
    serve({ ...usage, repos: { current: 500, limit: -1 } });
    const { container } = renderWithProviders(<UsageAttention enterIndex={1} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("nothing while loading, and nothing without usage", () => {
    serve(undefined, { isLoading: true });
    const loading = renderWithProviders(<UsageAttention enterIndex={1} />);
    expect(loading.container).toBeEmptyDOMElement();
    loading.unmount();

    serve(null);
    const none = renderWithProviders(<UsageAttention enterIndex={1} />);
    expect(none.container).toBeEmptyDOMElement();
  });

  it("nothing inside the callout is muted", () => {
    serve({ ...usage, repos: { current: 21, limit: 25 } });
    renderWithProviders(<UsageAttention enterIndex={1} />);

    expect(
      screen.getByTestId("analytics-usage-attention").querySelector(".text-muted-foreground"),
    ).toBeNull();
  });
});
