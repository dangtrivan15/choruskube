import type { BottleneckNode } from "@/lib/types";
import { formatNodeLabel } from "@/lib/nodeLabel";

export function formatDuration(seconds: number | null): string {
  if (seconds === null) return "-";
  if (seconds < 60) return `${seconds.toFixed(0)}s`;
  if (seconds < 3600) return `${(seconds / 60).toFixed(1)}m`;
  return `${(seconds / 3600).toFixed(1)}h`;
}

/** The ten slowest nodes, each named in words rather than by its snake_case slug. */
export function bottleneckRows(nodes: readonly BottleneckNode[]): BottleneckNode[] {
  return nodes.slice(0, 10).map((node) => ({ ...node, label: formatNodeLabel(node.label) }));
}
