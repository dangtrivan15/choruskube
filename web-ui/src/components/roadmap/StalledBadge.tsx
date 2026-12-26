import { Clock } from "lucide-react";
import { Pill } from "@/components/ui/Pill";

interface StalledBadgeProps {
  stalled: boolean;
  /**
   * `"default"` vs `"compact"` — same icon, text, and render-nothing-unless-`stalled` contract
   * either way; only the padding/text/icon size differ, mirroring `ReadinessBadge`'s own variant.
   */
  size?: "default" | "compact";
  /** `null` drops the native `title`, for a badge inside an element whose own preview explains it. */
  title?: null;
  "data-testid"?: string;
}

/**
 * Shared "Stalled" activity indicator, mirroring `ReadinessBadge`'s structure exactly: a plain
 * `boolean` prop instead of a tri-state readiness (there is no third "unknown" state for
 * staleness), rendering nothing at all unless `stalled` is `true`.
 */
export default function StalledBadge({ stalled, size = "default", title, "data-testid": dataTestId }: StalledBadgeProps) {
  if (!stalled) return null;

  return (
    <Pill
      tone="neutral"
      dot
      icon={Clock}
      size={size}
      data-testid={dataTestId}
      title={title === null ? undefined : "Stalled — no recent activity"}
    >
      Stalled
    </Pill>
  );
}
