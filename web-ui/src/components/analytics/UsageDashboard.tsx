import { useCurrentOrg } from "@/hooks/useCurrentOrg";
import { useUsageSummary } from "@/hooks/useUsage";
import { AnalyticsSection } from "@/components/analytics/AnalyticsSection";
import { clusterQuotas, orgQuotas, type QuotaTone, type UsageQuota } from "@/components/analytics/usageQuotas";
import { Pill } from "@/components/ui/Pill";
import { Skeleton } from "@/components/ui/skeleton";
import StatusCallout from "@/components/ui/StatusCallout";
import { cn } from "@/lib/utils";

const FILL: Record<QuotaTone, string> = {
  info: "bg-status-info",
  warning: "bg-status-warning",
  error: "bg-status-error",
};

function QuotaMeter({ quota }: { quota: UsageQuota }) {
  const { title, current, limit, unlimited, pct, tone, near, subtitle } = quota;
  return (
    <div data-testid={quota["data-testid"]} className="min-w-0 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{title}</p>
        {near && (
          <Pill tone={tone} size="compact" dot data-testid="usage-quota-chip">
            {tone === "error" ? "Critical" : "Warning"}
          </Pill>
        )}
      </div>
      <p className="text-lg font-semibold tracking-tight tabular-nums">
        {current}{" "}
        <span className="text-sm font-normal text-muted-foreground">/ {unlimited ? "Unlimited" : limit}</span>
      </p>
      {/* The amount above and the pill carry the meaning; the fill only repeats it, so it need not reach 3:1 on its track. */}
      <div aria-hidden className="h-1.5 w-full overflow-hidden rounded-full bg-wash">
        <div className={cn("h-full rounded-full", FILL[tone])} style={{ width: `${pct}%` }} />
      </div>
      {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
    </div>
  );
}

function QuotaGrid({ quotas, wide = false }: { quotas: UsageQuota[]; wide?: boolean }) {
  return (
    <div className={cn("grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2", wide && "lg:grid-cols-4")}>
      {quotas.map((q) => (
        <QuotaMeter key={q.title} quota={q} />
      ))}
    </div>
  );
}

function QuotaGridSkeleton({ count }: { count: number }) {
  return (
    <div
      className={cn(
        "grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2",
        count > 2 && "lg:grid-cols-4",
      )}
    >
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="space-y-1.5">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-6 w-16" />
          <Skeleton className="h-1.5 w-full" />
        </div>
      ))}
    </div>
  );
}

export default function UsageDashboard({ enterIndex }: { enterIndex?: number }) {
  const orgId = useCurrentOrg();
  const query = useUsageSummary(orgId);
  const { data } = query;

  // A build without quotas has no usage endpoint: its 404 reads as null, which means nothing to show.
  if (data === null) return null;

  const cluster = data ? clusterQuotas(data) : null;
  return (
    <>
      <AnalyticsSection
        title="Resource Usage"
        data-testid="analytics-usage"
        query={query}
        error="Failed to load usage data."
        loading={<QuotaGridSkeleton count={4} />}
        enterIndex={enterIndex}
      >
        {data && <QuotaGrid quotas={orgQuotas(data)} wide />}
      </AnalyticsSection>
      {data && (
        <AnalyticsSection
          title="Cluster Resources"
          data-testid="analytics-cluster"
          query={query}
          error="Failed to load usage data."
          loading={<QuotaGridSkeleton count={2} />}
          enterIndex={enterIndex}
          badge={
            data.k8sAggregate &&
            !data.k8sAggregate.enforced && (
              <Pill tone="neutral" size="compact">
                Monitoring Only
              </Pill>
            )
          }
        >
          {cluster ? (
            <QuotaGrid quotas={cluster} />
          ) : (
            <StatusCallout tone="error" title="Unable to reach cluster metrics">
              <p className="text-xs text-foreground">
                The API server cannot read node metrics. Check that the metrics-server is running and
                RBAC grants the API server list access to nodes and metrics.k8s.io resources.
              </p>
            </StatusCallout>
          )}
        </AnalyticsSection>
      )}
    </>
  );
}
