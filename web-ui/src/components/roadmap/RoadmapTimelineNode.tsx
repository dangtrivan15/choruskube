import { createContext, memo, useContext, type CSSProperties, type HTMLAttributes, type KeyboardEvent } from "react";
import { useStore, type NodeProps, type ReactFlowState } from "@xyflow/react";
import { Milestone, BookOpen } from "lucide-react";
import { cn } from "@/lib/utils";
import { stageColors } from "@/lib/timelineStage";
import { useTimelineFocusActivate } from "@/lib/timelineFocus";
import {
  TIMELINE_AXIS_BAND_TOP,
  type TimelineAxisTickNodeType,
  type TimelineEpicLaneNodeType,
  type TimelineStoryNodeType,
} from "@/lib/timelineLayout";
import { riskDisplayOrder } from "@/lib/timelineRisk";
import ReadinessBadge from "@/components/roadmap/ReadinessBadge";
import StalledBadge from "@/components/roadmap/StalledBadge";
import PriorityBadge from "@/components/roadmap/PriorityBadge";
import RoadmapTimelineItemPreview from "@/components/roadmap/RoadmapTimelineItemPreview";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { sectionHeadingVariants } from "@/components/ui/SectionHeading";

/** Enter/Space activates a node the same way a click does (item-detail hover/click). */
function isActivationKey(event: KeyboardEvent<HTMLDivElement>): boolean {
  return event.key === "Enter" || event.key === " " || event.key === "Spacebar";
}

const PinContext = createContext(false);

/**
 * `true` pins each lane header to the pane's left edge while the pane starts right of flow x = 0,
 * and the axis row to the pane's top while the pane's top is below the row's own band.
 */
export const TimelinePinProvider = PinContext.Provider;

// Primitives, so a `Pin` re-renders only when a pan moves the pane's edge.
function paneLeftInFlow(s: ReactFlowState): number {
  return Math.max(0, -s.transform[0] / s.transform[2]);
}

function paneTopPastAxisBand(s: ReactFlowState): number {
  return Math.max(0, -s.transform[1] / s.transform[2] - TIMELINE_AXIS_BAND_TOP);
}

function unpinned(): number {
  return 0;
}

function usePin(offset: (s: ReactFlowState) => number): number {
  const pinned = useContext(PinContext);
  return useStore(pinned ? offset : unpinned);
}

/** A `transform`, so it never fights a `hover-lift` `translate` on the element inside. */
function pinStyle(x: number, y: number): CSSProperties | undefined {
  return x > 0 || y > 0 ? { transform: `translate(${x}px, ${y}px)` } : undefined;
}

interface PinProps extends HTMLAttributes<HTMLDivElement> {
  x?: (s: ReactFlowState) => number;
  y?: (s: ReactFlowState) => number;
  /** While the pin's x offset is above 0, fades the card's own colour out past its right edge, so tiles read as passing under it. */
  edgeFade?: boolean;
}

/** Alone in reading the pan, so a pan restyles it and React reuses the content it was handed. */
function Pin({ x = unpinned, y = unpinned, edgeFade = false, children, ...rest }: PinProps) {
  const pinX = usePin(x);
  const pinY = usePin(y);
  return (
    <div {...rest} style={pinStyle(pinX, pinY)}>
      {children}
      {edgeFade && pinX > 0 && (
        <span
          aria-hidden
          data-testid="roadmap-timeline-pin-fade"
          className="pointer-events-none absolute left-full top-0 h-full w-3 bg-linear-to-r from-card to-transparent"
        />
      )}
    </div>
  );
}

/**
 * Lane header node — one per Epic, at the left of its row (x=0, see computeRoadmapTimelineLayout),
 * sliding with the pane's left edge when `TimelinePinProvider` says so. Purely a label; the
 * Epic's Stories on the same lane carry the actual time-plotted markers. Clickable — the actual
 * event handling lives on the parent `<ReactFlow>`'s `onNodeClick` (RoadmapTimeline), this
 * component only needs to look interactive and stay clickable (no `pointer-events: none`). Also
 * keyboard-activatable (Enter/Space) via `useTimelineFocusActivate` — the same wrapper-level focus
 * call a click makes — and shows a hover preview: a non-interactive `Tooltip` rendering
 * `RoadmapTimelineItemPreview`, matching the `TruncatedText` idiom already used elsewhere.
 */
function EpicLaneNode({ data }: NodeProps<TimelineEpicLaneNodeType>) {
  const colors = stageColors(data.stage);
  const risk = riskDisplayOrder(data);
  const activate = useTimelineFocusActivate();

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!isActivationKey(event)) return;
    event.preventDefault();
    activate?.(data.epicId);
  }

  // The pin rides this wrapper, apart from the header's lift; the card under it keeps a well-toned
  // header opaque over the tiles passing beneath.
  return (
    <Pin x={paneLeftInFlow} edgeFade className="relative rounded-lg bg-card">
      <Tooltip>
        <TooltipTrigger
          render={
            // The Tooltip is the one preview; a native `title` here or on a badge would show a second.
            <div
              data-testid="roadmap-timeline-epic-lane"
              data-label={data.title}
              data-focused={data.isFocused ? "true" : "false"}
              data-risk={risk}
              role="button"
              tabIndex={0}
              onKeyDown={handleKeyDown}
              className={cn(
                "flex w-[240px] cursor-pointer flex-col gap-1 rounded-lg border px-3 py-2 hover-lift",
                colors.bg,
                colors.border,
                data.isFocused && "ring-2 ring-ring ring-offset-2 ring-offset-card",
              )}
            />
          }
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className={cn("shrink-0", colors.text)}>
              <Milestone aria-hidden className="size-4" />
            </span>
            <span className="truncate text-sm font-medium">{data.title}</span>
          </span>
          <span className="flex flex-wrap items-center gap-1">
            <PriorityBadge
              priority={data.priority}
              size="compact"
              title={null}
              data-testid="roadmap-timeline-epic-priority-badge"
            />
            <ReadinessBadge
              readiness={data.blocked ? "BLOCKED" : null}
              size="compact"
              title={null}
              data-testid="roadmap-timeline-epic-blocked-badge"
            />
            {data.stalled && (
              <StalledBadge stalled size="compact" title={null} data-testid="roadmap-timeline-epic-stalled-badge" />
            )}
          </span>
        </TooltipTrigger>
        <TooltipContent>
          <RoadmapTimelineItemPreview item={data} />
        </TooltipContent>
      </Tooltip>
    </Pin>
  );
}

/**
 * Story marker node — plotted along its Epic's lane at an X position derived from the Story's
 * `createdAt` (see computeRoadmapTimelineLayout's time scale). A compact two-row tile rather than
 * the full card RoadmapGraphNode renders, since a lane can hold many markers side by side.
 * Clickable, keyboard-activatable, and hover-previewed — see EpicLaneNode's doc comment above.
 */
function StoryNode({ data }: NodeProps<TimelineStoryNodeType>) {
  const colors = stageColors(data.stage);
  const risk = riskDisplayOrder(data);
  const activate = useTimelineFocusActivate();

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!isActivationKey(event)) return;
    event.preventDefault();
    activate?.(data.epicId, data.storyId);
  }

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div
            data-testid="roadmap-timeline-story-node"
            data-label={data.title}
            data-focused={data.isFocused ? "true" : "false"}
            data-risk={risk}
            role="button"
            tabIndex={0}
            onKeyDown={handleKeyDown}
            className={cn(
              "flex w-[176px] cursor-pointer flex-col gap-1 rounded-lg border px-2 py-1.5 text-xs hover-lift",
              colors.bg,
              colors.border,
              data.isFocused && "ring-2 ring-ring ring-offset-2 ring-offset-card",
            )}
          />
        }
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <span className={cn("shrink-0", colors.text)}>
            <BookOpen aria-hidden className="size-3" />
          </span>
          <span className="truncate">{data.title}</span>
        </span>
        {/* One row, never wrapped: a tile is TIMELINE_ROW_HEIGHT minus the gap tall, so two risk badges push the priority to its icon. */}
        <span className="flex items-center gap-1">
          <PriorityBadge
            priority={data.priority}
            size="compact"
            iconOnly={data.blocked && data.stalled}
            title={null}
            data-testid="roadmap-timeline-story-priority-badge"
          />
          <ReadinessBadge
            readiness={data.blocked ? "BLOCKED" : null}
            size="compact"
            title={null}
            data-testid="roadmap-timeline-story-blocked-badge"
          />
          {data.stalled && (
            <StalledBadge stalled size="compact" title={null} data-testid="roadmap-timeline-story-stalled-badge" />
          )}
        </span>
      </TooltipTrigger>
      <TooltipContent>
        <RoadmapTimelineItemPreview item={data} />
      </TooltipContent>
    </Tooltip>
  );
}

function AxisTickNode({ data }: NodeProps<TimelineAxisTickNodeType>) {
  if (data.caption) {
    // The corner where the pinned row meets the pinned headers: opaque and as wide as a header, down
    // to the band's bottom, so the ticks passing it go under.
    return (
      <Pin x={paneLeftInFlow} y={paneTopPastAxisBand} className="h-8 w-[240px] bg-card">
        <span data-testid="roadmap-timeline-axis-caption" className={sectionHeadingVariants()}>
          {data.label}
        </span>
      </Pin>
    );
  }
  return (
    <Pin
      y={paneTopPastAxisBand}
      data-testid="roadmap-timeline-axis-tick"
      className="flex flex-col items-start gap-1 whitespace-nowrap text-xs text-muted-foreground"
    >
      <span aria-hidden className="h-1.5 w-px bg-muted-foreground" />
      {data.label}
    </Pin>
  );
}

/** The axis row's opaque band, so no tile or header shows through the row while it is pinned. */
function AxisBandNode() {
  return <Pin y={paneTopPastAxisBand} data-testid="roadmap-timeline-axis-band" className="h-full w-full bg-card" />;
}

export const RoadmapTimelineEpicLaneNode = memo(EpicLaneNode);
export const RoadmapTimelineStoryNode = memo(StoryNode);
export const RoadmapTimelineAxisTick = memo(AxisTickNode);
export const RoadmapTimelineAxisBand = memo(AxisBandNode);
