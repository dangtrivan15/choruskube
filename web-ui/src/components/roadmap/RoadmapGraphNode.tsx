import { memo } from "react";
import { Handle, Position, type NodeProps, type Node } from "@xyflow/react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { statusColorTokens, statusTone } from "@/lib/statusColors";
import { roadmapLevelMeta } from "@/lib/roadmapLevel";
import PriorityBadge from "@/components/roadmap/PriorityBadge";
import ReadinessBadge from "@/components/roadmap/ReadinessBadge";
import TruncatedText from "@/components/ui/TruncatedText";
import type { Readiness } from "@/lib/types";

export type RoadmapItemType = "epic" | "story" | "task";

export interface RoadmapGraphNodeData {
  label: string;
  itemType: RoadmapItemType;
  /** Task `status` ("backlog"/"in_progress"/"done") or container `stage` ("backlog"/"in_progress"/"rolled_out"). */
  status: string;
  /**
   * Dependency-readiness. `null`/undefined (Epics, which can't
   * participate in a dependency edge, or a not-yet-computed value) renders no
   * indicator — only an explicit "BLOCKED" does.
   */
  readiness?: Readiness | null;
  /**
   * Prioritization level (Epic/Story/Task — the roadmap
   * dependencies/priorities/milestones feature gave Task its own `priority`
   * too). Typed loosely and optional: a stale/older payload may omit it —
   * `PriorityBadge` renders nothing for an unknown value rather than crashing.
   */
  priority?: string | null;
  /** Direct child count (Stories under an Epic, Tasks under a Story). Undefined/0 for a leaf Task. */
  childCount?: number;
  /** Whether this node's children are currently hidden. Ignored when `childCount` is falsy. */
  collapsed?: boolean;
  onToggleCollapse?: (nodeId: string) => void;
  [key: string]: unknown;
}

export type RoadmapGraphNodeType = Node<RoadmapGraphNodeData, "roadmap">;

/**
 * Work-item states don't share a vocabulary with run-execution statuses
 * (running/awaiting_human/...), but the same semantic color tokens apply once
 * translated: backlog reads as neutral/pending, in_progress as the "active"
 * info color, and both terminal states as success.
 *
 * Two vocabularies land here on purpose: Epic/Story nodes carry a board `stage`
 * (whose terminal value is `rolled_out`), Task nodes carry a `status` (whose
 * terminal value is `done`). They are deliberately not merged upstream — only
 * a Task can be "done", only a container can be "rolled out" — so both map here.
 */
const STATUS_TOKEN_MAP: Record<string, string> = {
  backlog: "pending",
  in_progress: "running",
  done: "completed",
  rolled_out: "completed",
};

function getStatusColors(status: string) {
  const mapped = STATUS_TOKEN_MAP[status] ?? status;
  const tokens = statusColorTokens(mapped);
  const tone = statusTone(mapped);
  return {
    // A tint or the well alone reads 1.0–1.4:1 against the canvas, so every tile keeps a full-strength edge in its tone.
    surface: cn(tone === "neutral" || tone === "accent" ? "bg-well" : tokens.tint, "border", tokens.border),
    text: tokens.text,
  };
}

/** Primary handle style: visible dot (top-target, bottom-source). */
const primaryHandleClass = "!bg-muted-foreground !size-2";
/** Secondary handle style: invisible, zero-size (used for routing only). */
const secondaryHandleClass = "!bg-transparent !size-0 !min-w-0 !min-h-0 !border-0";

function RoadmapGraphNode({ id, data, selected }: NodeProps<RoadmapGraphNodeType>) {
  const colors = getStatusColors(data.status);
  const hasChildren = (data.childCount ?? 0) > 0;
  const isBlocked = data.readiness === "BLOCKED";
  const ItemTypeIcon = roadmapLevelMeta(data.itemType).Icon;

  return (
    <>
      <Handle id="target-top" type="target" position={Position.Top} className={primaryHandleClass} />
      <Handle id="target-left" type="target" position={Position.Left} className={secondaryHandleClass} />
      <Handle id="target-right" type="target" position={Position.Right} className={secondaryHandleClass} />
      <Handle id="target-bottom" type="target" position={Position.Bottom} className={secondaryHandleClass} />

      {/* Three fixed rows, so a node's height never depends on its facts; priority and Blocked share the last row. */}
      <div
        data-testid="roadmap-graph-node"
        data-item-type={data.itemType}
        data-label={data.label}
        data-collapsed={hasChildren ? (data.collapsed ? "true" : "false") : undefined}
        data-selected={selected ? "true" : "false"}
        className={cn(
          "flex h-[80px] w-[176px] flex-col justify-between rounded-lg px-3 py-2 hover-lift",
          colors.surface,
          selected && "ring-2 ring-ring ring-offset-2 ring-offset-card",
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn("shrink-0", colors.text)} data-testid="roadmap-graph-node-status-icon">
            <ItemTypeIcon aria-hidden className="size-5" />
          </span>
          <TruncatedText className="min-w-0 text-sm font-medium">{data.label}</TruncatedText>
          {hasChildren && (
            <button
              type="button"
              data-testid="roadmap-graph-node-toggle-collapse"
              aria-label={data.collapsed ? "Expand" : "Collapse"}
              className="nodrag ml-auto shrink-0 rounded p-0.5 text-foreground hover:bg-wash"
              onClick={(event) => {
                event.stopPropagation();
                data.onToggleCollapse?.(id);
              }}
            >
              {data.collapsed ? (
                <ChevronRight className="size-3.5" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium capitalize text-foreground">
            {data.status.replace(/_/g, " ")}
          </span>
          {hasChildren && (
            <span
              data-testid="roadmap-graph-node-child-count"
              className="rounded-full bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground"
            >
              {data.childCount}
            </span>
          )}
        </div>

        <div className="flex h-4 items-center gap-1">
          <PriorityBadge priority={data.priority} size="compact" data-testid="roadmap-graph-node-priority" />
          {isBlocked && (
            <ReadinessBadge readiness="BLOCKED" size="compact" data-testid="roadmap-graph-node-blocked-badge" />
          )}
        </div>
      </div>

      <Handle id="source-bottom" type="source" position={Position.Bottom} className={primaryHandleClass} />
      <Handle id="source-left" type="source" position={Position.Left} className={secondaryHandleClass} />
      <Handle id="source-right" type="source" position={Position.Right} className={secondaryHandleClass} />
      <Handle id="source-top" type="source" position={Position.Top} className={secondaryHandleClass} />
    </>
  );
}

export default memo(RoadmapGraphNode);
