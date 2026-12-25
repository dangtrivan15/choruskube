import { statusColorTokens, statusTone, type StatusTone } from "@/lib/statusColors";

/**
 * Roadmap board stages (backlog/in_progress/rolled_out) don't share a vocabulary with the
 * semantic status tokens (success/warning/...), so map them the same way RoadmapGraphNode maps
 * work-item status into a color token.
 *
 * Extracted out of `RoadmapTimelineNode` (where it was module-private) so the timeline node, the
 * hover preview, and the detail panel all render a stage badge identically instead of each
 * re-deriving the mapping over `statusColorTokens` (item-detail hover/click feature).
 */
export const STAGE_TOKEN_MAP: Record<string, string> = {
  backlog: "pending",
  in_progress: "running",
  rolled_out: "completed",
};

export function stageTone(stage: string): StatusTone {
  return statusTone(STAGE_TOKEN_MAP[stage] ?? stage);
}

/**
 * Neutral reads as the well, as the run graph's nodes do. A fill alone reads 1.0–1.4:1 against
 * the canvas, so each stage also has a full-strength edge in its tone.
 */
export function stageColors(stage: string): { bg: string; border: string; text: string } {
  const tokens = statusColorTokens(STAGE_TOKEN_MAP[stage] ?? stage);
  const tone = stageTone(stage);
  return {
    bg: tone === "neutral" || tone === "accent" ? "bg-well" : tokens.tint,
    border: tokens.border,
    text: tokens.text,
  };
}
