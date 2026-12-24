import type { StatusTone } from "@/lib/statusColors";

export type ChartTone = "chart-1" | "chart-2" | "chart-3" | "chart-4" | "chart-5";
export type PillTone = StatusTone | ChartTone;

/** Complete class literals — Tailwind emits only classes written out in full. `mark` colours icons, never words. */
export const PILL_TONE_CLASSES: Record<PillTone, { tint: string; mark: string; dot: string }> = {
  success: { tint: "bg-tint-status-success", mark: "text-status-success", dot: "before:bg-status-success" },
  error: { tint: "bg-tint-status-error", mark: "text-status-error", dot: "before:bg-status-error" },
  info: { tint: "bg-tint-status-info", mark: "text-status-info", dot: "before:bg-status-info" },
  warning: { tint: "bg-tint-status-warning", mark: "text-status-warning", dot: "before:bg-status-warning" },
  accent: { tint: "bg-tint-status-accent", mark: "text-status-accent", dot: "before:bg-status-accent" },
  neutral: { tint: "bg-tint-status-neutral", mark: "text-status-neutral", dot: "before:bg-status-neutral" },
  "chart-1": { tint: "bg-tint-chart-1", mark: "text-chart-1", dot: "before:bg-chart-1" },
  "chart-2": { tint: "bg-tint-chart-2", mark: "text-chart-2", dot: "before:bg-chart-2" },
  "chart-3": { tint: "bg-tint-chart-3", mark: "text-chart-3", dot: "before:bg-chart-3" },
  "chart-4": { tint: "bg-tint-chart-4", mark: "text-chart-4", dot: "before:bg-chart-4" },
  "chart-5": { tint: "bg-tint-chart-5", mark: "text-chart-5", dot: "before:bg-chart-5" },
};
