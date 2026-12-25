import type { UsageSummaryResponse } from "@/lib/types";

export const QUOTA_WARNING_PCT = 80;
export const QUOTA_CRITICAL_PCT = 90;

export type QuotaTone = "info" | "warning" | "error";

export interface UsageQuota {
  title: string;
  current: number;
  limit: number;
  unlimited: boolean;
  /** 0 when unlimited, else min(current / limit * 100, 100). */
  pct: number;
  tone: QuotaTone;
  /** Not unlimited, and at or past the warning line. */
  near: boolean;
  amount: string;
  subtitle?: string;
  "data-testid": string;
}

export function parseQuantity(val: string): number {
  if (val.endsWith("Gi")) return Math.round(parseFloat(val) * 1024);
  if (val.endsWith("Mi")) return Math.round(parseFloat(val));
  return parseFloat(val);
}

function quota(
  title: string,
  current: number,
  limit: number,
  extra: { amount?: string; subtitle?: string } = {},
): UsageQuota {
  // limit <= 0 is the sentinel for "unlimited" (the API sends -1 for system-tier orgs).
  const unlimited = limit <= 0;
  const pct = unlimited ? 0 : Math.min((current / limit) * 100, 100);
  return {
    title,
    current,
    limit,
    unlimited,
    pct,
    tone: pct >= QUOTA_CRITICAL_PCT ? "error" : pct >= QUOTA_WARNING_PCT ? "warning" : "info",
    near: !unlimited && pct >= QUOTA_WARNING_PCT,
    amount: extra.amount ?? `${current} of ${unlimited ? "Unlimited" : limit}`,
    subtitle: extra.subtitle,
    "data-testid": `quota-${title.toLowerCase().replace(/\s+/g, "-")}`,
  };
}

export function orgQuotas(data: UsageSummaryResponse): UsageQuota[] {
  const since = (periodStart: string) => `Since ${new Date(periodStart).toLocaleDateString()}`;
  return [
    quota("Concurrent Runs", data.concurrentRuns.current, data.concurrentRuns.limit),
    quota("Repositories", data.repos.current, data.repos.limit),
    quota("Monthly Runs", data.monthlyRuns.current, data.monthlyRuns.limit, {
      subtitle: since(data.monthlyRuns.periodStart),
    }),
    quota("Monthly Executions", data.monthlyNodeExecutions.current, data.monthlyNodeExecutions.limit, {
      subtitle: since(data.monthlyNodeExecutions.periodStart),
    }),
  ];
}

export function clusterQuotas(data: UsageSummaryResponse): UsageQuota[] | null {
  const k = data.k8sAggregate;
  if (!k) return null;
  return [
    quota("CPU (cores)", parseFloat(k.totalCpuAllocated), parseFloat(k.maxCpuPerOrg)),
    quota("Memory", parseQuantity(k.totalMemoryAllocated), parseQuantity(k.maxMemoryPerOrg), {
      amount: `${k.totalMemoryAllocated} of ${k.maxMemoryPerOrg}`,
      subtitle: `${k.totalMemoryAllocated} / ${k.maxMemoryPerOrg}`,
    }),
  ];
}
