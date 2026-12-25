import { useCurrentOrg } from "@/hooks/useCurrentOrg";
import { useUsageSummary } from "@/hooks/useUsage";
import { clusterQuotas, orgQuotas } from "@/components/analytics/usageQuotas";
import StatusCallout from "@/components/ui/StatusCallout";
import { enterStyle } from "@/lib/motion";

/** One sentence at the top of the page naming every quota at or past its warning line. */
export default function UsageAttention({ enterIndex }: { enterIndex: number }) {
  const { data } = useUsageSummary(useCurrentOrg());
  const near = data ? [...orgQuotas(data), ...(clusterQuotas(data) ?? [])].filter((q) => q.near) : [];
  if (near.length === 0) return null;

  return (
    <div data-testid="analytics-usage-attention" className="motion-enter" style={enterStyle(enterIndex)}>
      <StatusCallout tone={near.some((q) => q.tone === "error") ? "error" : "warning"} title="Usage near its limit">
        <p>{near.map((q) => `${q.title} at ${Math.round(q.pct)}% (${q.amount})`).join(" · ")}</p>
      </StatusCallout>
    </div>
  );
}
