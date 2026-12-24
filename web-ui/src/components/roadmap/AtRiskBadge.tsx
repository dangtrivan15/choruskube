import { AlertTriangle } from "lucide-react";
import { Pill } from "@/components/ui/Pill";

interface AtRiskBadgeProps {
  atRisk: boolean;
  /** `MilestoneResponse.atRiskItemCount` — how many Epics/Stories under it are individually at risk. */
  count: number;
  /**
   * `"default"` vs `"compact"` — same icon, text, and render-nothing-unless-`atRisk` contract
   * either way; only the padding/text/icon size differ, mirroring `StalledBadge`'s own variant.
   */
  size?: "default" | "compact";
  "data-testid"?: string;
}

/**
 * Shared "At Risk" indicator for a Milestone whose target date has passed while it still has
 * incomplete Epics — mirrors `StalledBadge`'s structure exactly: a plain `boolean` prop, warning
 * styling, rendering nothing at all unless `atRisk` is `true`.
 */
export default function AtRiskBadge({
  atRisk,
  count,
  size = "default",
  "data-testid": dataTestId,
}: AtRiskBadgeProps) {
  if (!atRisk) return null;

  return (
    <Pill
      tone="warning"
      dot
      icon={AlertTriangle}
      size={size}
      data-testid={dataTestId}
      title={`At risk — ${count} item${count === 1 ? "" : "s"} past target date`}
    >
      At Risk{count > 0 ? ` (${count})` : ""}
    </Pill>
  );
}
