import { describe, it, expect } from "vitest";
import { orgQuotas, clusterQuotas, parseQuantity } from "../usageQuotas";
import type { UsageSummaryResponse } from "@/lib/types";

function usage(overrides: Partial<UsageSummaryResponse> = {}): UsageSummaryResponse {
  return {
    organizationId: "org-1",
    concurrentRuns: { current: 3, limit: 10 },
    repos: { current: 2, limit: 25 },
    monthlyRuns: { current: 42, limit: 500, periodStart: "2026-04-01T00:00:00Z" },
    monthlyNodeExecutions: { current: 387, limit: 5000, periodStart: "2026-04-01T00:00:00Z" },
    ...overrides,
  };
}

describe("usageQuotas", () => {
  it("a quota's tone and nearness follow 80% and 90%", () => {
    const at = (current: number) => orgQuotas(usage({ concurrentRuns: { current, limit: 100 } }))[0];
    expect(at(79)).toMatchObject({ tone: "info", near: false, amount: "79 of 100" });
    expect(at(80)).toMatchObject({ tone: "warning", near: true });
    expect(at(90)).toMatchObject({ tone: "error", near: true });
    expect(at(250).pct).toBe(100);
  });

  it("an unlimited quota (limit <= 0) is never near and reads pct 0", () => {
    const q = orgQuotas(usage({ repos: { current: 500, limit: -1 } }))[1];
    expect(q).toMatchObject({ unlimited: true, pct: 0, near: false, tone: "info" });
  });

  it("memory reads its raw quantities, and its numbers parse Gi and Mi", () => {
    const cluster = clusterQuotas(
      usage({
        k8sAggregate: {
          totalCpuAllocated: "24",
          maxCpuPerOrg: "32",
          totalMemoryAllocated: "66Gi",
          maxMemoryPerOrg: "64Gi",
          enforced: false,
        },
      }),
    )!;
    const memory = cluster[1];
    expect(memory.amount).toBe("66Gi of 64Gi");
    expect(memory.current).toBe(67584);
    expect(memory.subtitle).toBe("66Gi / 64Gi");
    expect(parseQuantity("512Mi")).toBe(512);
    expect(parseQuantity("2")).toBe(2);
  });

  it("the org quotas keep today's order and test ids", () => {
    const q = orgQuotas(usage());
    expect(q.map((x) => x["data-testid"])).toEqual([
      "quota-concurrent-runs",
      "quota-repositories",
      "quota-monthly-runs",
      "quota-monthly-executions",
    ]);
    expect(q[2].subtitle).toMatch(/^Since /);
    expect(q[0].subtitle).toBeUndefined();
  });

  it("the cluster quotas keep their ids, and are null without an aggregate", () => {
    expect(clusterQuotas(usage())).toBeNull();
    const cluster = clusterQuotas(
      usage({
        k8sAggregate: {
          totalCpuAllocated: "24",
          maxCpuPerOrg: "32",
          totalMemoryAllocated: "10Gi",
          maxMemoryPerOrg: "64Gi",
          enforced: true,
        },
      }),
    )!;
    expect(cluster.map((x) => x["data-testid"])).toEqual(["quota-cpu-(cores)", "quota-memory"]);
    expect(cluster[0]).toMatchObject({ current: 24, limit: 32, amount: "24 of 32" });
  });
});
