import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ReactFlow, Controls, type NodeMouseHandler, type ReactFlowInstance } from "@xyflow/react";
import "@xyflow/react/dist/style.css";

import type { RoadmapTimelineResponse } from "@/lib/types";
import { flowFitPadding } from "@/lib/dagViewport";
import { viewportMotion } from "@/lib/motion";
import { computeRoadmapTimelineLayout, type TimelineFlowNode } from "@/lib/timelineLayout";
import { TimelineFocusProvider } from "@/lib/timelineFocus";
import { RoadmapTimelineAxisTick, RoadmapTimelineEpicLaneNode, RoadmapTimelineStoryNode } from "./RoadmapTimelineNode";

const nodeTypes = {
  "timeline-epic-lane": RoadmapTimelineEpicLaneNode,
  "timeline-story": RoadmapTimelineStoryNode,
  "timeline-axis-tick": RoadmapTimelineAxisTick,
};

/** Zoom level used when panning to a newly-focused node. */
const FOCUS_PAN_ZOOM = 1;

/** On a phone the lanes' headers and the axis start readable at the top-left, rather than the whole roadmap at 10%. */
export const TIMELINE_COMPACT_VIEWPORT = { x: 16, y: 56, zoom: 0.9 } as const;

interface RoadmapTimelineProps {
  data: RoadmapTimelineResponse;
  focusedEpicId?: string;
  focusedStoryId?: string;
  /** Called when an Epic lane or Story marker is clicked — `storyId` is omitted for a lane click. */
  onFocusChange?: (epicId: string, storyId?: string) => void;
  /** Px a floating panel covers on the right. */
  insetRight?: number;
  /** Phone tier. */
  compact?: boolean;
  /** `false` makes the refit for a new `insetRight` instant, as when the window crosses a breakpoint. */
  animateRefit?: boolean;
}

/**
 * Roadmap Timeline View canvas: one horizontal lane per Epic, its Stories plotted along a shared
 * time axis. Renders on the same `@xyflow/react` substrate as the Roadmap Graph View, but with
 * `computeRoadmapTimelineLayout`'s synchronous time-scale layout instead of ELK — there is no
 * async layout step here, so (unlike RoadmapGraph) this needs no `useEffect`/loading-fallback
 * dance around the layout call.
 */
export default function RoadmapTimeline({
  data,
  focusedEpicId,
  focusedStoryId,
  onFocusChange,
  insetRight,
  compact,
  animateRefit = true,
}: RoadmapTimelineProps) {
  const { nodes, edges } = useMemo(
    () => computeRoadmapTimelineLayout(data, { epicId: focusedEpicId, storyId: focusedStoryId }),
    [data, focusedEpicId, focusedStoryId],
  );
  // State, not a ref: `@xyflow/react`'s `onInit` fires asynchronously (internally deferred via
  // `setTimeout`, after `viewportInitialized` flips), strictly after this component's own mount
  // effects have already run once. A ref write from that callback wouldn't trigger a re-render, so
  // the pan-to-focus effect below — whose whole job is restoring focus *on arrival*, i.e.
  // exactly the first-render case — would see a still-null instance and silently never pan. State
  // makes the instance becoming ready itself trigger the re-render this effect depends on.
  const [flowInstance, setFlowInstance] = useState<ReactFlowInstance<TimelineFlowNode> | null>(null);

  const onNodeClick: NodeMouseHandler<TimelineFlowNode> = useCallback(
    (_event, node) => {
      if (!onFocusChange) return;
      if (node.type === "timeline-epic-lane") {
        onFocusChange(node.data.epicId);
      } else if (node.type === "timeline-story") {
        onFocusChange(node.data.epicId, node.data.storyId);
      }
    },
    [onFocusChange],
  );

  // Keyboard (Enter/Space) counterpart of onNodeClick above, exposed to the leaf nodes via
  // TimelineFocusContext (pointer clicks keep using onNodeClick unchanged) — a leaf already knows
  // its own epicId/storyId from `data`, so this just forwards to the same onFocusChange. Forwards
  // with exactly one argument for an Epic-lane activation (storyId omitted, not passed as
  // `undefined`) so it's indistinguishable from onNodeClick's own call shape above — callers doing
  // strict arg-list assertions (e.g. `toHaveBeenCalledWith("epic-1")`) see the same call either way.
  const onActivate = useCallback(
    (epicId: string, storyId?: string) => {
      if (storyId) {
        onFocusChange?.(epicId, storyId);
      } else {
        onFocusChange?.(epicId);
      }
    },
    [onFocusChange],
  );

  const inset = insetRight ?? 0;
  const focusedId = focusedStoryId ?? focusedEpicId ?? null;

  // Pan to whatever just became focused — the Story marker if one is focused, otherwise the Epic
  // lane — bringing the item's start into the space left of the panel. It runs only when the focus
  // changes, so a live update never moves the view; a missing id or instance is a no-op until it exists.
  const lastCentredRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focusedId) {
      lastCentredRef.current = null;
      return;
    }
    if (!flowInstance || lastCentredRef.current === focusedId) return;
    const node = nodes.find((n) => n.id === focusedId);
    if (!node) return;
    lastCentredRef.current = focusedId;
    flowInstance.setCenter(node.position.x + inset / 2, node.position.y, { zoom: FOCUS_PAN_ZOOM, ...viewportMotion() });
  }, [flowInstance, focusedId, nodes, inset]);

  // The panel opening or closing with nothing focused refits the roadmap beside it.
  const lastInsetRef = useRef(inset);
  useEffect(() => {
    if (lastInsetRef.current === inset) return;
    lastInsetRef.current = inset;
    if (!flowInstance || compact || focusedId) return;
    const motion = viewportMotion();
    flowInstance.fitView({ padding: flowFitPadding(inset), maxZoom: 1, ...motion, ...(!animateRefit && { duration: 0 }) });
    // Keyed on the inset alone, so no other prop change refits here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inset]);

  const fitOptions = { padding: flowFitPadding(inset), maxZoom: 1 };

  return (
    <div data-testid="roadmap-timeline-container" className="relative h-full w-full">
      <TimelineFocusProvider value={onActivate}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onInit={setFlowInstance}
          onNodeClick={onNodeClick}
          fitView={!compact}
          fitViewOptions={fitOptions}
          defaultViewport={compact ? TIMELINE_COMPACT_VIEWPORT : undefined}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={true}
          minZoom={0.1}
          maxZoom={2}
          proOptions={{ hideAttribution: true }}
        >
          <Controls showInteractive={false} fitViewOptions={fitOptions} />
        </ReactFlow>
      </TimelineFocusProvider>
    </div>
  );
}
