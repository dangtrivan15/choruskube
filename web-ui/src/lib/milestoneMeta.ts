import type { LucideIcon } from "lucide-react";
import { Flag } from "lucide-react";
import type { ChartTone } from "@/lib/pillTones";

export interface MilestoneInfo {
  /** Milestone display icon — shared across every Milestone (there is no per-kind icon, unlike
   * Priority/RoadmapLevel: a Milestone is a free-form user-created label, not a fixed enum). */
  Icon: LucideIcon;
  /** Pill tone for the chip. */
  tone: ChartTone;
  /** Icon-only accent class — never apply to a text word. */
  textClass: string;
  /** Opaque tint class (`bg-tint-chart-*`) — backdrop-independent, unlike a translucent `/N` modifier. */
  bgClass: string;
  /** Border accent class (paired with `/40` opacity). */
  borderClass: string;
  /** Solid-fill class for a small leading hue dot beside the (ink) label. */
  dotClass: string;
}

/**
 * Accent palette a Milestone's chip picks from, deterministically, by its id — reusing the
 * existing `--color-chart-*` tokens (registered in index.css for both themes) rather than new
 * dedicated tokens, mirroring `roadmapLevel.ts`'s and `priorityMeta.ts`'s existing convention.
 * Unlike those two (a fixed 3-value enum with one accent apiece), a Milestone is a free-form
 * user-created label with no bounded set of values — the palette exists purely so distinct
 * Milestones read as visually distinct chips on a crowded Roadmap list/timeline, not to encode
 * meaning in any one color.
 */
const PALETTE: Omit<MilestoneInfo, "Icon">[] = [
  { tone: "chart-1", textClass: "text-chart-1", bgClass: "bg-tint-chart-1", borderClass: "border-chart-1/40", dotClass: "bg-chart-1" },
  { tone: "chart-2", textClass: "text-chart-2", bgClass: "bg-tint-chart-2", borderClass: "border-chart-2/40", dotClass: "bg-chart-2" },
  { tone: "chart-3", textClass: "text-chart-3", bgClass: "bg-tint-chart-3", borderClass: "border-chart-3/40", dotClass: "bg-chart-3" },
  { tone: "chart-4", textClass: "text-chart-4", bgClass: "bg-tint-chart-4", borderClass: "border-chart-4/40", dotClass: "bg-chart-4" },
  { tone: "chart-5", textClass: "text-chart-5", bgClass: "bg-tint-chart-5", borderClass: "border-chart-5/40", dotClass: "bg-chart-5" },
];

/** Small, non-cryptographic string hash (djb2) — deterministic across renders/reloads. */
function hashString(value: string): number {
  let hash = 5381;
  for (let i = 0; i < value.length; i++) {
    hash = (hash * 33) ^ value.charCodeAt(i);
  }
  return Math.abs(hash);
}

/**
 * Returns the icon/accent for a Milestone, keyed off its `id` (stable across a rename, so a
 * given Milestone's chip color never shifts just because its name changed).
 */
export function milestoneMeta(milestoneId: string): MilestoneInfo {
  const palette = PALETTE[hashString(milestoneId) % PALETTE.length];
  return { Icon: Flag, ...palette };
}
