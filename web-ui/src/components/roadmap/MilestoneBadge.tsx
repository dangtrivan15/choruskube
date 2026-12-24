import { milestoneMeta } from "@/lib/milestoneMeta";
import { Pill } from "@/components/ui/Pill";
import { cn } from "@/lib/utils";
import type { MilestoneRef } from "@/lib/types";

interface MilestoneBadgeProps {
  /**
   * The Epic's assigned Milestone, or `null`/`undefined` when unassigned — renders nothing in
   * that case (an Epic with no Milestone shows no chip at all, unlike `PriorityBadge` which
   * always has a value to show).
   */
  milestone: MilestoneRef | null | undefined;
  /**
   * `"default"` (detail pages, list rows) vs `"compact"` (cramped board card rows, timeline
   * markers) — mirrors `PriorityBadge`'s two sizes.
   */
  size?: "default" | "compact";
  className?: string;
  "data-testid"?: string;
}

/**
 * Release-grouping chip for an Epic's assigned Milestone (the "Group Epics under
 * a named Milestone / Release" feature) — reused everywhere a Milestone reference appears
 * (Roadmap list rows, Epic detail page). See `milestoneMeta.ts` for the per-Milestone accent.
 */
export default function MilestoneBadge({
  milestone,
  size = "default",
  className,
  "data-testid": dataTestId,
}: MilestoneBadgeProps) {
  if (!milestone) return null;

  const meta = milestoneMeta(milestone.id);
  return (
    <Pill
      tone={meta.tone}
      dot
      icon={meta.Icon}
      size={size}
      data-testid={dataTestId ?? "milestone-badge"}
      title={milestone.name}
      className={cn("w-fit min-w-0 shrink", className)}
    >
      <span className="min-w-0 truncate">{milestone.name}</span>
    </Pill>
  );
}
