import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent } from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  Controls,
  ControlButton,
  useReactFlow,
  useStore,
  useStoreApi,
  type NodeMouseHandler,
  type OnMove,
  type ReactFlowState,
  type Rect as FlowRect,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

import type { RoadmapTimelineResponse } from "@/lib/types";
import { CLICK_FOCUS_WINDOW_MS } from "@/lib/canvasReveal";
import { flowFitPadding, type Rect, type Viewport } from "@/lib/dagViewport";
import { lastInputWasPointer } from "@/lib/inputModality";
import { viewportMotion } from "@/lib/motion";
import { computeRoadmapTimelineLayout, type TimelineFlowNode } from "@/lib/timelineLayout";
import {
  newestStory,
  timelineCentreViewport,
  timelineOpeningViewport,
  timelineRevealViewport,
  TIMELINE_READABLE_ZOOM,
} from "@/lib/timelineViewport";
import { TimelineFocusProvider } from "@/lib/timelineFocus";
import {
  RoadmapTimelineAxisBand,
  RoadmapTimelineAxisTick,
  RoadmapTimelineEpicLaneNode,
  RoadmapTimelineStoryNode,
  TimelinePinProvider,
} from "./RoadmapTimelineNode";

const nodeTypes = {
  "timeline-epic-lane": RoadmapTimelineEpicLaneNode,
  "timeline-story": RoadmapTimelineStoryNode,
  "timeline-axis-tick": RoadmapTimelineAxisTick,
  "timeline-axis-band": RoadmapTimelineAxisBand,
};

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

type ViewportMotion = ReturnType<typeof viewportMotion>;

/** A window drag resizes the pane every frame; the opening is re-applied once it settles. */
const RESIZE_DEBOUNCE_MS = 100;

function toRect(r: FlowRect): Rect {
  return { x: r.x, y: r.y, w: r.width, h: r.height };
}

/** The store's internal nodes carry `measured`; the caller's controlled nodes never do. */
function allNodesMeasured(s: ReactFlowState): boolean {
  if (s.nodeLookup.size === 0) return false;
  for (const node of s.nodeLookup.values()) {
    if (!node.measured.width || !node.measured.height) return false;
  }
  return true;
}

function viewportReady(s: ReactFlowState): boolean {
  return !!s.panZoom && s.width > 0 && s.height > 0;
}

function fitViewLabel(s: ReactFlowState): string {
  return s.ariaLabelConfig["controls.fitView.ariaLabel"];
}

function paneWidth(s: ReactFlowState): number {
  return s.width;
}

function paneHeight(s: ReactFlowState): number {
  return s.height;
}

/** The smallest pan, from the store's current view, that brings a lane header or tile into the clear area. */
function revealFromStore(
  state: ReactFlowState,
  item: Rect,
  laneHeader: boolean,
  insetRight: number,
  axisBand: boolean,
): Viewport | null {
  if (!viewportReady(state)) return null;
  const [x, y, zoom] = state.transform;
  return timelineRevealViewport({
    viewport: { x, y, zoom },
    width: state.width,
    height: state.height,
    insetRight,
    item,
    laneHeader,
    axisBand,
  });
}

/** React Flow's own fit icon, which it doesn't export, so the replacement control looks the same. */
function FitViewIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 30" aria-hidden>
      <path d="M3.692 4.63c0-.53.4-.938.939-.938h5.215V0H4.708C2.13 0 0 2.054 0 4.63v5.216h3.692V4.631zM27.354 0h-5.2v3.692h5.17c.53 0 .984.4.984.939v5.215H32V4.631A4.624 4.624 0 0027.354 0zm.954 24.83c0 .532-.4.94-.939.94h-5.215v3.768h5.215c2.577 0 4.631-2.13 4.631-4.707v-5.139h-3.692v5.139zm-23.677.94c-.531 0-.939-.4-.939-.94v-5.138H0v5.139c0 2.577 2.13 4.707 4.708 4.707h5.138V25.77H4.631z" />
    </svg>
  );
}

/**
 * Roadmap Timeline View canvas: one horizontal lane per Epic, its Stories plotted along a shared
 * time axis. Renders on the same `@xyflow/react` substrate as the Roadmap Graph View, but with
 * `computeRoadmapTimelineLayout`'s synchronous time-scale layout instead of ELK — there is no
 * async layout step here, so (unlike RoadmapGraph) this needs no `useEffect`/loading-fallback
 * dance around the layout call.
 */
export default function RoadmapTimeline(props: RoadmapTimelineProps) {
  return (
    <ReactFlowProvider>
      <TimelineCanvas {...props} />
    </ReactFlowProvider>
  );
}

function TimelineCanvas({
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
  const newest = useMemo(() => newestStory(data), [data]);
  const axisBand = useMemo(() => nodes.some((n) => n.type === "timeline-axis-band"), [nodes]);
  const flow = useReactFlow<TimelineFlowNode>();
  const store = useStoreApi();
  // The pan-to-focus effect restores a focus on arrival, so it has to re-run once the viewport and
  // the pane it centres in exist; the opening also waits for every node's size.
  const ready = useStore(viewportReady);
  const nodesMeasured = useStore(allNodesMeasured);
  const fitLabel = useStore(fitViewLabel);
  const width = useStore(paneWidth);
  const height = useStore(paneHeight);
  // Set once a view is in place: the opening, an arrival's pan once it lands, or a later move to the
  // opening that lands where an arrival's pan was cut off.
  const [placed, setPlaced] = useState(false);
  const whenLanded = useCallback((move: Promise<boolean> | null) => {
    if (move) void move.then(() => setPlaced(true));
    else setPlaced(true);
  }, []);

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

  // The view is still the opening until the person moves it, or a pick, an arrival or a reveal does;
  // Fit View makes it the opening again. While it is, a panel change or a pane resize re-applies it.
  const atOpeningRef = useRef(false);
  const leaveOpening = useCallback(() => {
    atOpeningRef.current = false;
  }, []);
  const onMove: OnMove = useCallback((event) => {
    // A move in script, this canvas's own included, has no event.
    if (event) atOpeningRef.current = false;
  }, []);

  // Reads the store at call time: an effect can run in the commit that hands React Flow new nodes.
  function goToOpening(motion?: ViewportMotion): Promise<boolean> | null {
    const state = store.getState();
    if (!viewportReady(state) || !allNodesMeasured(state)) return null;
    const laneIds = newest?.laneIds.filter((id) => state.nodeLookup.has(id));
    const lane = laneIds?.length ? flow.getNodesBounds(laneIds) : null;
    const tile = newest && state.nodeLookup.has(newest.storyId) ? toRect(flow.getNodesBounds([newest.storyId])) : null;
    const viewport = timelineOpeningViewport({
      width: state.width,
      height: state.height,
      bounds: toRect(flow.getNodesBounds([...state.nodeLookup.keys()])),
      newestLane: lane ? { top: lane.y, bottom: lane.y + lane.height } : null,
      newestTile: tile,
      insetRight: inset,
    });
    return viewport ? flow.setViewport(viewport, motion) : null;
  }

  // Once, before the first paint that shows the nodes. A phone keeps its own start, and an arrival
  // with a Story is placed by the pan to it; one with an Epic alone opens, then steps the lane's row
  // into view. A live update never re-opens.
  const openedRef = useRef(false);
  useLayoutEffect(() => {
    if (openedRef.current || !ready || !nodesMeasured) return;
    openedRef.current = true;
    if (compact) {
      // A phone's default viewport is its opening; an arrival there is placed once its pan lands.
      if (!focusedId) {
        setPlaced(true);
        atOpeningRef.current = true;
      }
      return;
    }
    if (focusedStoryId) return;
    goToOpening();
    if (!focusedId) {
      setPlaced(true);
      atOpeningRef.current = true;
    }
    // Keyed on readiness alone; the guard above makes it run once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, nodesMeasured]);

  // Show whatever just became focused. Off a phone, a Story's start is centred in the space left of
  // the panel, but never under the pinned headers, and a lane keeps the view's x and only steps its
  // row into view, after the opening. It runs only when the focus changes, so a live update never moves the view.
  const lastShownRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focusedId) {
      lastShownRef.current = null;
      return;
    }
    if (!ready || lastShownRef.current === focusedId) return;
    const node = nodes.find((n) => n.id === focusedId);
    if (!node) return;
    if (compact) {
      lastShownRef.current = focusedId;
      const centre = { zoom: TIMELINE_READABLE_ZOOM, ...viewportMotion() };
      whenLanded(flow.setCenter(node.position.x + inset / 2, node.position.y, centre));
      return;
    }
    const state = store.getState();
    if (node.type === "timeline-epic-lane") {
      if (!nodesMeasured || !openedRef.current) return;
      lastShownRef.current = focusedId;
      const viewport = revealFromStore(state, toRect(flow.getNodesBounds([node.id])), true, inset, axisBand);
      whenLanded(viewport && flow.setViewport(viewport, viewportMotion()));
      return;
    }
    lastShownRef.current = focusedId;
    const viewport = timelineCentreViewport({
      width: state.width,
      height: state.height,
      insetRight: inset,
      item: node.position,
      zoom: TIMELINE_READABLE_ZOOM,
    });
    whenLanded(flow.setViewport(viewport, viewportMotion()));
  }, [flow, store, ready, nodesMeasured, compact, focusedId, nodes, inset, axisBand, whenLanded]);

  // A pick or an arrival leaves the opening, whether or not its item needed a move. Declared before the
  // panel refit, which sees a pick made on a hidden panel in the same render.
  const lastFocusRef = useRef(focusedId);
  useEffect(() => {
    if (focusedId !== null && focusedId !== lastFocusRef.current) atOpeningRef.current = false;
    lastFocusRef.current = focusedId;
  }, [focusedId]);

  // Read by the resize refit when it fires, so it sees the tier and the inset of that moment.
  const latestRef = useRef({ compact, goToOpening });
  useEffect(() => {
    latestRef.current = { compact, goToOpening };
  });
  const resizeRefitRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  function cancelResizeRefit() {
    if (resizeRefitRef.current) clearTimeout(resizeRefitRef.current);
    resizeRefitRef.current = null;
  }
  useEffect(() => cancelResizeRefit, []);

  // A pane resize, such as the nav rail being pinned, re-applies the opening at once when it settles.
  const lastSizeRef = useRef({ width, height });
  useEffect(() => {
    if (lastSizeRef.current.width === width && lastSizeRef.current.height === height) return;
    lastSizeRef.current = { width, height };
    if (!openedRef.current) return;
    cancelResizeRefit();
    resizeRefitRef.current = setTimeout(() => {
      resizeRefitRef.current = null;
      if (!latestRef.current.compact && atOpeningRef.current) latestRef.current.goToOpening();
    }, RESIZE_DEBOUNCE_MS);
  }, [width, height]);

  // The panel opening or closing re-applies the opening beside it, while the view is still the opening.
  const lastInsetRef = useRef(inset);
  useEffect(() => {
    if (lastInsetRef.current === inset) return;
    lastInsetRef.current = inset;
    cancelResizeRefit();
    if (compact || !atOpeningRef.current) return;
    const refit = goToOpening({ ...viewportMotion(), ...(!animateRefit && { duration: 0 }) });
    if (refit) whenLanded(refit);
    // Keyed on the inset alone, so no other prop change refits here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inset]);

  // React Flow's own pan on a focused node needs its wrapper focused and ignores the panel; here the
  // tile's own button takes focus, and any focus but a click's own (a key, a script, assistive
  // technology) that lands it outside the clear area brings it in.
  function onCanvasFocus(event: FocusEvent<HTMLDivElement>) {
    if (compact || lastInputWasPointer(CLICK_FOCUS_WINDOW_MS)) return;
    const id = (event.target as HTMLElement).closest<HTMLElement>(".react-flow__node")?.dataset.id;
    const node = nodes.find((n) => n.id === id);
    if (node?.type !== "timeline-epic-lane" && node?.type !== "timeline-story") return;
    const laneHeader = node.type === "timeline-epic-lane";
    const viewport = revealFromStore(store.getState(), toRect(flow.getNodesBounds([node.id])), laneHeader, inset, axisBand);
    if (!viewport) return;
    atOpeningRef.current = false;
    void flow.setViewport(viewport, viewportMotion());
  }

  function fitToOpening() {
    const fit = goToOpening(viewportMotion());
    if (!fit) return;
    atOpeningRef.current = true;
    whenLanded(fit);
  }

  return (
    <div
      data-testid="roadmap-timeline-container"
      className="relative h-full w-full"
      data-viewport-ready={placed ? "true" : "false"}
      onFocus={onCanvasFocus}
    >
      <TimelineFocusProvider value={onActivate}>
        <TimelinePinProvider value={!compact}>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodeClick={onNodeClick}
            onMove={onMove}
            defaultViewport={compact ? TIMELINE_COMPACT_VIEWPORT : undefined}
            nodesDraggable={false}
            nodesConnectable={false}
            // Off a phone the tile's own button is its one tab stop: a focusable wrapper would add a
            // second, and React Flow's own pan for it, which ignores the panel.
            nodesFocusable={!!compact}
            elementsSelectable={true}
            minZoom={0.1}
            maxZoom={2}
            proOptions={{ hideAttribution: true }}
          >
            {compact ? (
              <Controls
                showInteractive={false}
                fitViewOptions={{ padding: flowFitPadding(inset), maxZoom: 1 }}
                onZoomIn={leaveOpening}
                onZoomOut={leaveOpening}
                onFitView={leaveOpening}
              />
            ) : (
              // React Flow's own fit control queues its fit to land after any `onFitView`, so it can't reach
              // the opening view. Lying flat is what TIMELINE_CONTROLS_HEIGHT assumes.
              <Controls
                showInteractive={false}
                showFitView={false}
                orientation="horizontal"
                onZoomIn={leaveOpening}
                onZoomOut={leaveOpening}
              >
                <ControlButton
                  className="react-flow__controls-fitview"
                  onClick={fitToOpening}
                  title={fitLabel}
                  aria-label={fitLabel}
                >
                  <FitViewIcon />
                </ControlButton>
              </Controls>
            )}
          </ReactFlow>
        </TimelinePinProvider>
      </TimelineFocusProvider>
    </div>
  );
}
