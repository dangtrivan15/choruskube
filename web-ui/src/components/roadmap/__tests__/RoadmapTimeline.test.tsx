import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentType, type ReactNode } from "react";
import { renderWithProviders } from "@/__tests__/test-utils";
import type { RoadmapTimelineResponse, TimelineEpicSummary, TimelineStorySummary } from "@/lib/types";
import { TIMELINE_AXIS_BAND_TOP, TIMELINE_AXIS_ORIGIN_X, TIMELINE_LANE_HEIGHT } from "@/lib/timelineLayout";
import { TIMELINE_CONTROLS_HEIGHT } from "@/lib/timelineViewport";
import { flowFitPadding } from "@/lib/dagViewport";
import { installInputModality } from "@/lib/inputModality";
import { VIEWPORT_DURATION_MS, VIEWPORT_EASE } from "@/lib/motion";

// Input modality is module state, recorded only once installed; the pan reads it.
installInputModality();

// The canvas's flow helpers, asserted against directly. Referenced only at render time, so they are
// initialised by then although vi.mock's factory is hoisted above them.
const setCenterMock = vi.fn();
const fitViewMock = vi.fn();
const setViewportMock = vi.fn();
const getNodesBoundsMock = vi.fn();
const flowInstance = {
  setCenter: setCenterMock,
  fitView: fitViewMock,
  setViewport: setViewportMock,
  getNodesBounds: getNodesBoundsMock,
};

interface MockInternalNode {
  position: { x: number; y: number };
  measured: { width: number; height: number };
}

// The latest props the flow and its pieces received, and the store the canvas and its lanes read.
// As React Flow does, the mocked flow measures its nodes after it mounts (each at its type's size)
// and notifies the store's subscribers; with `measureOnLayout` off they stay unmeasured until
// `measureNodes()`, as new nodes do between a live update and React Flow's resize observer.
const flowProbe = vi.hoisted(() => ({
  flow: null as Record<string, unknown> | null,
  controls: null as Record<string, unknown> | null,
  background: vi.fn(),
  store: {
    width: 1216,
    height: 570,
    transform: [0, 0, 1] as [number, number, number],
    panZoom: {} as object | null,
    nodeLookup: new Map<string, MockInternalNode>(),
    ariaLabelConfig: { "controls.fitView.ariaLabel": "Fit View" } as Record<string, string>,
  },
  listeners: new Set<() => void>(),
  measureOnLayout: true,
}));

const MEASURED: Record<string, { width: number; height: number }> = {
  "timeline-epic-lane": { width: 240, height: 58 },
  "timeline-story": { width: 176, height: 50 },
  "timeline-axis-tick": { width: 40, height: 20 },
};

interface MockFlowNode {
  id: string;
  type: string;
  position: { x: number; y: number };
  width?: number;
  height?: number;
  data: unknown;
}

/** A node with a fixed size renders at it, as React Flow sizes its wrapper; others at their type's size. */
function sizeOf(n: MockFlowNode) {
  return n.width && n.height ? { width: n.width, height: n.height } : MEASURED[n.type];
}

function notifyStore() {
  flowProbe.listeners.forEach((notify) => notify());
}

function measureNodes() {
  for (const [id, node] of flowProbe.store.nodeLookup) {
    node.measured = sizeOf((flowProbe.flow?.nodes as MockFlowNode[]).find((n) => n.id === id)!);
  }
  notifyStore();
}

/** Moves the mocked viewport, as a pan or a zoom does. */
function panStoreTo(x: number, y: number, zoom: number) {
  act(() => {
    flowProbe.store.transform = [x, y, zoom];
    notifyStore();
  });
}

/** The bounds React Flow would report for the measured nodes with these ids. */
function measuredBounds(ids: string[]) {
  const boxes = ids.flatMap((id) => {
    const n = flowProbe.store.nodeLookup.get(id);
    return n ? [{ x: n.position.x, y: n.position.y, x2: n.position.x + n.measured.width, y2: n.position.y + n.measured.height }] : [];
  });
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, width: Math.max(...boxes.map((b) => b.x2)) - x, height: Math.max(...boxes.map((b) => b.y2)) - y };
}

// Mock @xyflow/react for the same reason RoadmapGraph.test.tsx does (real ReactFlow's d3-zoom/
// d3-drag pointer handlers crash happy-dom) — this mock renders our own node components directly
// (unmocked) inside wrappers shaped like React Flow's (`.react-flow__node[data-id]`), so
// RoadmapTimeline's own click, focus and viewport logic all still executes for real.
vi.mock("@xyflow/react", async () => {
  const react = await import("react");
  return {
    ReactFlowProvider: ({ children }: { children?: ReactNode }) => children,
    ReactFlow: (props: {
      nodes: MockFlowNode[];
      nodeTypes: Record<string, ComponentType<{ id: string; data: unknown }>>;
      onNodeClick?: (event: unknown, node: { id: string; type: string; data: unknown }) => void;
      children?: ReactNode;
    }) => {
      flowProbe.flow = props;
      const { nodes, nodeTypes, onNodeClick, children } = props;
      react.useLayoutEffect(() => {
        flowProbe.store.nodeLookup = new Map(
          nodes.map((n) => [
            n.id,
            { position: n.position, measured: flowProbe.measureOnLayout ? sizeOf(n) : { width: 0, height: 0 } },
          ]),
        );
        notifyStore();
      }, [nodes]);
      return (
        <div data-testid="mock-react-flow-pane">
          {nodes.map((n) => {
            const Comp = nodeTypes[n.type];
            return (
              <div
                key={n.id}
                className="react-flow__node"
                data-id={n.id}
                data-testid={`mock-node-${n.id}`}
                onClick={(e) => onNodeClick?.(e, n)}
              >
                {/* React Flow falls back to its default node for a type it has no component for. */}
              {Comp && <Comp id={n.id} data={n.data} />}
              </div>
            );
          })}
          {children}
        </div>
      );
    },
    Controls: (props: Record<string, unknown> & { children?: ReactNode }) => {
      flowProbe.controls = props;
      return <div data-testid="mock-controls">{props.children}</div>;
    },
    ControlButton: (props: Record<string, unknown> & { children?: ReactNode }) => <button type="button" {...props} />,
    Background: (props: Record<string, unknown>) => {
      flowProbe.background(props);
      return null;
    },
    useReactFlow: () => flowInstance,
    useStore: (selector: (s: typeof flowProbe.store) => unknown) =>
      react.useSyncExternalStore(
        (notify) => {
          flowProbe.listeners.add(notify);
          return () => flowProbe.listeners.delete(notify);
        },
        () => selector(flowProbe.store),
      ),
    useStoreApi: () => ({ getState: () => flowProbe.store }),
  };
});

// Each real priority badge and axis caption render, recorded so a test can see what a pan re-renders.
const renders = vi.hoisted(() => ({ badges: [] as string[], captions: 0 }));
vi.mock("@/components/roadmap/PriorityBadge", async (importOriginal) => {
  const { default: PriorityBadge } = await importOriginal<typeof import("@/components/roadmap/PriorityBadge")>();
  return {
    default: (props: Parameters<typeof PriorityBadge>[0]) => {
      renders.badges.push(props["data-testid"] ?? "");
      return <PriorityBadge {...props} />;
    },
  };
});
vi.mock("@/components/ui/SectionHeading", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/SectionHeading")>();
  return {
    ...actual,
    sectionHeadingVariants: (...args: Parameters<typeof actual.sectionHeadingVariants>) => {
      renders.captions++;
      return actual.sectionHeadingVariants(...args);
    },
  };
});

import RoadmapTimeline, { TIMELINE_COMPACT_VIEWPORT } from "@/components/roadmap/RoadmapTimeline";

function makeStory(overrides: Partial<TimelineStorySummary> = {}): TimelineStorySummary {
  return {
    id: "story-1",
    epicId: "epic-1",
    title: "Story",
    stage: "backlog",
    priority: "medium",
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    readiness: "READY",
    stalled: false,
    ...overrides,
  };
}

function makeEpic(overrides: Partial<TimelineEpicSummary> = {}): TimelineEpicSummary {
  return {
    id: "epic-1",
    title: "Epic",
    stage: "backlog",
    priority: "medium",
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    stories: [],
    stalled: false,
    milestone: null,
    ...overrides,
  };
}

beforeEach(() => {
  setCenterMock.mockReset();
  setCenterMock.mockResolvedValue(true);
  fitViewMock.mockReset();
  setViewportMock.mockReset();
  setViewportMock.mockImplementation(async (viewport: { x: number; y: number; zoom: number }) => {
    flowProbe.store.transform = [viewport.x, viewport.y, viewport.zoom];
    notifyStore();
    return true;
  });
  getNodesBoundsMock.mockReset();
  getNodesBoundsMock.mockImplementation(measuredBounds);
  flowProbe.background.mockReset();
  flowProbe.flow = null;
  flowProbe.controls = null;
  flowProbe.store.width = 1216;
  flowProbe.store.height = 570;
  flowProbe.store.transform = [0, 0, 1];
  flowProbe.store.panZoom = {};
  flowProbe.store.nodeLookup = new Map();
  flowProbe.measureOnLayout = true;
  renders.badges.length = 0;
  renders.captions = 0;
  fireEvent.pointerDown(document);
});

const EASED = { duration: VIEWPORT_DURATION_MS, ease: VIEWPORT_EASE };
const INSTANT = { duration: 0, ease: VIEWPORT_EASE };
/** The clear area's bottom edge in the 1216×570 pane: PAD above the zoom controls. */
const CLEAR_BOTTOM = 570 - TIMELINE_CONTROLS_HEIGHT - 24;

// Eight lanes, the newest Story in the first: Story 2 sits at x 2660 and the last header at y 672..730.
const eightLanes = (): RoadmapTimelineResponse => ({
  epics: [
    makeEpic({
      id: "epic-1",
      stories: [
        makeStory({ id: "story-1", epicId: "epic-1", createdAt: "2026-04-01T00:00:00Z" }),
        makeStory({ id: "story-2", epicId: "epic-1", createdAt: "2026-05-01T00:00:00Z" }),
      ],
    }),
    ...Array.from({ length: 7 }, (_, i) => makeEpic({ id: `epic-${i + 2}`, title: `Epic ${i + 2}` })),
  ],
});
// Right-aligned PAD left of the panel at 100%, the axis band PAD from the top.
const EIGHT_LANES_OPENING = { x: 1216 - 358 - 24 - 2836, y: 24 + 48, zoom: 1 };

describe("RoadmapTimeline", () => {
  it("clicking an Epic lane node calls onFocusChange with just the epicId", async () => {
    const onFocusChange = vi.fn();
    const data: RoadmapTimelineResponse = { epics: [makeEpic({ id: "epic-1" })] };
    renderWithProviders(<RoadmapTimeline data={data} onFocusChange={onFocusChange} />);
    const user = userEvent.setup();

    await user.click(screen.getByTestId("mock-node-epic-1"));

    expect(onFocusChange).toHaveBeenCalledWith("epic-1");
    expect(onFocusChange).toHaveBeenCalledTimes(1);
  });

  it("clicking a Story node calls onFocusChange with the epic id and story id", async () => {
    const onFocusChange = vi.fn();
    const data: RoadmapTimelineResponse = {
      epics: [makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", epicId: "epic-1" })] })],
    };
    renderWithProviders(<RoadmapTimeline data={data} onFocusChange={onFocusChange} />);
    const user = userEvent.setup();

    await user.click(screen.getByTestId("mock-node-story-1"));

    expect(onFocusChange).toHaveBeenCalledWith("epic-1", "story-1");
  });

  it("does not throw when a node is clicked and no onFocusChange is provided", async () => {
    const data: RoadmapTimelineResponse = { epics: [makeEpic({ id: "epic-1" })] };
    renderWithProviders(<RoadmapTimeline data={data} />);
    const user = userEvent.setup();

    await expect(user.click(screen.getByTestId("mock-node-epic-1"))).resolves.not.toThrow();
  });

  describe("keyboard activation", () => {
    it("pressing Enter on a focused Epic lane node invokes onFocusChange with just the epicId, same as a click", async () => {
      const onFocusChange = vi.fn();
      const data: RoadmapTimelineResponse = { epics: [makeEpic({ id: "epic-1" })] };
      renderWithProviders(<RoadmapTimeline data={data} onFocusChange={onFocusChange} />);
      const user = userEvent.setup();

      screen.getByTestId("roadmap-timeline-epic-lane").focus();
      await user.keyboard("{Enter}");

      // waitFor (not a bare synchronous assertion) so the hover-preview Tooltip's own
      // focus-triggered open state — an unrelated async update — has a chance to flush first.
      await waitFor(() => expect(onFocusChange).toHaveBeenCalledWith("epic-1"));
      expect(onFocusChange).toHaveBeenCalledTimes(1);
    });

    it("pressing Space on a focused Story node invokes onFocusChange with the epic id and story id, same as a click", async () => {
      const onFocusChange = vi.fn();
      const data: RoadmapTimelineResponse = {
        epics: [makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", epicId: "epic-1" })] })],
      };
      renderWithProviders(<RoadmapTimeline data={data} onFocusChange={onFocusChange} />);
      const user = userEvent.setup();

      screen.getByTestId("roadmap-timeline-story-node").focus();
      await user.keyboard(" ");

      await waitFor(() => expect(onFocusChange).toHaveBeenCalledWith("epic-1", "story-1"));
    });

    it("does not throw when a node is keyboard-activated and no onFocusChange is provided", async () => {
      const data: RoadmapTimelineResponse = { epics: [makeEpic({ id: "epic-1" })] };
      renderWithProviders(<RoadmapTimeline data={data} />);
      const user = userEvent.setup();

      screen.getByTestId("roadmap-timeline-epic-lane").focus();
      await expect(user.keyboard("{Enter}")).resolves.not.toThrow();
    });

    it("ignores keys other than Enter/Space", async () => {
      const onFocusChange = vi.fn();
      const data: RoadmapTimelineResponse = { epics: [makeEpic({ id: "epic-1" })] };
      renderWithProviders(<RoadmapTimeline data={data} onFocusChange={onFocusChange} />);
      const user = userEvent.setup();

      screen.getByTestId("roadmap-timeline-epic-lane").focus();
      await user.keyboard("{Tab}");

      expect(onFocusChange).not.toHaveBeenCalled();
    });
  });

  it("centers on the focused Story node's position once the instance is ready", async () => {
    const data: RoadmapTimelineResponse = {
      epics: [makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", epicId: "epic-1" })] })],
    };
    renderWithProviders(<RoadmapTimeline data={data} focusedEpicId="epic-1" focusedStoryId="story-1" />);

    // Single Story in the whole response ⇒ buildTimeScale anchors it at the axis origin (no time
    // range to scale against); lane index 0 ⇒ y=0, at the 570px pane's middle.
    expect(setViewportMock).toHaveBeenCalledWith({ x: 1216 / 2 - TIMELINE_AXIS_ORIGIN_X, y: 570 / 2, zoom: 1 }, EASED);
    expect(setCenterMock).not.toHaveBeenCalled();
  });

  it("an arrival with an Epic alone opens, then steps the lane's row into view, keeping x", async () => {
    renderWithProviders(<RoadmapTimeline data={eightLanes()} focusedEpicId="epic-8" insetRight={358} />);

    expect(setViewportMock).toHaveBeenNthCalledWith(1, EIGHT_LANES_OPENING, undefined);
    expect(setViewportMock).toHaveBeenNthCalledWith(
      2,
      { x: EIGHT_LANES_OPENING.x, y: CLEAR_BOTTOM - (7 * TIMELINE_LANE_HEIGHT + 58), zoom: 1 },
      EASED,
    );
    expect(setCenterMock).not.toHaveBeenCalled();
  });

  it("(guard: phones keep the centring) on a phone an Epic focus centres its lane", async () => {
    const data: RoadmapTimelineResponse = {
      epics: [makeEpic({ id: "epic-1" }), makeEpic({ id: "epic-2" })],
    };
    renderWithProviders(<RoadmapTimeline data={data} focusedEpicId="epic-2" compact />);

    expect(setCenterMock).toHaveBeenCalledWith(0, TIMELINE_LANE_HEIGHT, { zoom: 1, ...EASED });
  });

  it("does not call setCenter when the focused id isn't present in the current layout", async () => {
    const data: RoadmapTimelineResponse = { epics: [makeEpic({ id: "epic-1" })] };
    renderWithProviders(<RoadmapTimeline data={data} focusedEpicId="epic-does-not-exist" />);

    expect(setCenterMock).not.toHaveBeenCalled();
  });

  it("does not call setCenter when nothing is focused", async () => {
    const data: RoadmapTimelineResponse = { epics: [makeEpic({ id: "epic-1" })] };
    renderWithProviders(<RoadmapTimeline data={data} />);

    expect(setCenterMock).not.toHaveBeenCalled();
  });

  describe("viewport", () => {
    const oneStory = (): RoadmapTimelineResponse => ({
      epics: [makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", epicId: "epic-1" })] })],
    });

    it("the pan brings the item's start into the space left of the panel", () => {
      renderWithProviders(
        <RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" focusedStoryId="story-1" insetRight={358} />,
      );

      expect(setViewportMock).toHaveBeenCalledWith({ x: (1216 - 358) / 2 - TIMELINE_AXIS_ORIGIN_X, y: 570 / 2, zoom: 1 }, EASED);
    });

    it("a keyboard activation of a Story moves the view at once", async () => {
      function Harness() {
        const [focus, setFocus] = useState<{ epicId: string; storyId?: string } | null>(null);
        return (
          <RoadmapTimeline
            data={oneStory()}
            focusedEpicId={focus?.epicId}
            focusedStoryId={focus?.storyId}
            onFocusChange={(epicId, storyId) => setFocus({ epicId, storyId })}
          />
        );
      }
      renderWithProviders(<Harness />);
      const user = userEvent.setup();

      screen.getByTestId("roadmap-timeline-story-node").focus();
      await user.keyboard("{Enter}");

      await waitFor(() =>
        expect(setViewportMock).toHaveBeenLastCalledWith({ x: 1216 / 2 - TIMELINE_AXIS_ORIGIN_X, y: 570 / 2, zoom: 1 }, INSTANT),
      );
    });

    it("a live update does not move the view", () => {
      const { rerender } = renderWithProviders(
        <RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" focusedStoryId="story-1" />,
      );
      expect(setViewportMock).toHaveBeenCalledTimes(1);

      rerender(<RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" focusedStoryId="story-1" />);
      expect(setViewportMock).toHaveBeenCalledTimes(1);
    });

    it("(guard: a cleared focus forgets the item it centred) clearing the focus and choosing the same item again centres it again", () => {
      const { rerender } = renderWithProviders(
        <RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" focusedStoryId="story-1" />,
      );
      rerender(<RoadmapTimeline data={oneStory()} />);
      rerender(<RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" focusedStoryId="story-1" />);

      expect(setViewportMock).toHaveBeenCalledTimes(2);
    });

    // Two Stories a month apart span the whole 2400px axis: bounds x 0..2836, y -48..58, so the fit
    // beside the 358px panel in a 1216×570 pane is 810 / 2836 ≈ 0.29, below the readable floor.
    const monthApart = (): RoadmapTimelineResponse => ({
      epics: [
        makeEpic({
          id: "epic-1",
          stories: [
            makeStory({ id: "story-1", epicId: "epic-1", createdAt: "2026-04-01T00:00:00Z" }),
            makeStory({ id: "story-2", epicId: "epic-1", createdAt: "2026-05-01T00:00:00Z" }),
          ],
        }),
      ],
    });
    // Right-aligned PAD left of the panel at 100%, the axis band PAD from the top.
    const OPENING = { x: 1216 - 358 - 24 - 2836, y: 24 + 48, zoom: 1 };
    const OPENING_NO_PANEL = { x: 1216 - 24 - 2836, y: 24 + 48, zoom: 1 };

    it("opens at 100% on the newest Stories once the canvas is measured, at once", () => {
      renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);

      expect(setViewportMock).toHaveBeenCalledTimes(1);
      expect(setViewportMock).toHaveBeenCalledWith(OPENING, undefined);
      expect(fitViewMock).not.toHaveBeenCalled();
      expect(setCenterMock).not.toHaveBeenCalled();
    });

    it("a roadmap that fits readably opens on the whole of it", () => {
      // One Story: bounds 436×106 fit at 100%, centred on the pane (React Flow's fit beside the panel).
      renderWithProviders(<RoadmapTimeline data={oneStory()} insetRight={358} />);

      expect(setViewportMock).toHaveBeenCalledWith({ x: (1216 - 436) / 2, y: (570 - 106) / 2 + 48, zoom: 1 }, undefined);
    });

    it("opens just far enough down to show the newest Story's lane PAD above the zoom controls", () => {
      // The newest Story is in the eighth lane, its row at y 672..730, below a 570px pane.
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", epicId: "epic-1", createdAt: "2026-04-01T00:00:00Z" })] }),
          ...Array.from({ length: 6 }, (_, i) => makeEpic({ id: `epic-${i + 2}` })),
          makeEpic({ id: "epic-8", stories: [makeStory({ id: "story-8", epicId: "epic-8", createdAt: "2026-05-01T00:00:00Z" })] }),
        ],
      };
      renderWithProviders(<RoadmapTimeline data={data} insetRight={358} />);

      expect(setViewportMock).toHaveBeenCalledWith({ x: OPENING.x, y: CLEAR_BOTTOM - (7 * TIMELINE_LANE_HEIGHT + 58), zoom: 1 }, undefined);
    });

    it("a multi-row newest lane opens with its rows, and the 8px clearance below them, PAD above the zoom controls", () => {
      // Three Stories created in the same instant take three rows of the eighth lane, y 672..846.
      const sameInstant = (id: string) => makeStory({ id, epicId: "epic-8", createdAt: "2026-05-01T00:00:00Z" });
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", epicId: "epic-1", createdAt: "2026-04-01T00:00:00Z" })] }),
          ...Array.from({ length: 6 }, (_, i) => makeEpic({ id: `epic-${i + 2}` })),
          makeEpic({ id: "epic-8", stories: [sameInstant("a"), sameInstant("b"), sameInstant("c")] }),
        ],
      };
      renderWithProviders(<RoadmapTimeline data={data} insetRight={358} />);

      expect(setViewportMock).toHaveBeenCalledWith({ x: OPENING.x, y: CLEAR_BOTTOM - (7 * TIMELINE_LANE_HEIGHT + 3 * 58), zoom: 1 }, undefined);
    });

    it("a lane taller than the pane keeps the newest Story in view when it sits in the lane's first row", () => {
      // Ten Stories in one instant fill ten rows (580px, taller than the 570px pane); a later one takes row 0.
      const early = (i: number) => makeStory({ id: `a${i}`, epicId: "epic-1", createdAt: "2026-04-01T00:00:00Z" });
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({
            id: "epic-1",
            stories: [...Array.from({ length: 10 }, (_, i) => early(i)), makeStory({ id: "newest", epicId: "epic-1", createdAt: "2026-05-01T00:00:00Z" })],
          }),
        ],
      };
      renderWithProviders(<RoadmapTimeline data={data} insetRight={358} />);

      const y = (setViewportMock.mock.calls[0][0] as { y: number }).y;
      // Tile at flow y 0: below the pinned axis band (40) plus PAD.
      expect(y).toBeGreaterThanOrEqual(40 + 24);
      expect(y + 50).toBeLessThanOrEqual(CLEAR_BOTTOM);
    });

    it("waits for the pane and its nodes to be measured", () => {
      flowProbe.store.width = 0;
      const { rerender } = renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);
      expect(setViewportMock).not.toHaveBeenCalled();

      flowProbe.store.width = 1216;
      rerender(<RoadmapTimeline data={monthApart()} insetRight={358} />);

      expect(setViewportMock).toHaveBeenCalledWith(OPENING, undefined);
    });

    it("an arrival with a Story focus is placed by the pan to it alone", () => {
      renderWithProviders(
        <RoadmapTimeline data={monthApart()} focusedEpicId="epic-1" focusedStoryId="story-1" insetRight={358} />,
      );

      // The centring alone: one move, and no opening before it.
      expect(setViewportMock).toHaveBeenCalledTimes(1);
      expect(setViewportMock).toHaveBeenCalledWith({ x: (1216 - 358) / 2 - TIMELINE_AXIS_ORIGIN_X, y: 570 / 2, zoom: 1 }, EASED);
    });

    describe("beside a 400px space (a 1024px window with the nav pinned)", () => {
      // Centring a Story's start in the 400px left of the panel would put it at 200, under the
      // headers pinned over 0..240; it stays PAD right of them instead.
      const CLEAR_OF_HEADERS = 240 + 24 - 2660;
      beforeEach(() => {
        flowProbe.store.width = 758;
      });

      it("the opening starts the newest tile PAD right of the pinned headers", () => {
        renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);

        expect(setViewportMock).toHaveBeenCalledWith({ x: CLEAR_OF_HEADERS, y: 24 + 48, zoom: 1 }, undefined);
      });

      it("an arrival with a Story starts it PAD right of the pinned headers", () => {
        renderWithProviders(
          <RoadmapTimeline data={monthApart()} focusedEpicId="epic-1" focusedStoryId="story-2" insetRight={358} />,
        );

        expect(setViewportMock).toHaveBeenCalledWith({ x: CLEAR_OF_HEADERS, y: 570 / 2, zoom: 1 }, EASED);
      });

      it("a Story click, and Enter after a keyboard reveal, keep its start PAD right of the pinned headers", async () => {
        function Harness() {
          const [focus, setFocus] = useState<{ epicId: string; storyId?: string } | null>(null);
          return (
            <RoadmapTimeline
              data={monthApart()}
              insetRight={358}
              focusedEpicId={focus?.epicId}
              focusedStoryId={focus?.storyId}
              onFocusChange={(epicId, storyId) => setFocus({ epicId, storyId })}
            />
          );
        }
        renderWithProviders(<Harness />);
        const user = userEvent.setup();

        await user.click(screen.getByTestId("mock-node-story-2"));
        expect(setViewportMock).toHaveBeenLastCalledWith({ x: CLEAR_OF_HEADERS, y: 570 / 2, zoom: 1 }, EASED);

        const tile = screen.getByTestId("mock-node-story-1").querySelector<HTMLElement>('[role="button"]')!;
        fireEvent.keyDown(document.body, { key: "Tab" });
        act(() => tile.focus());
        await user.keyboard("{Enter}");

        // Story 1 at the axis origin: centred it would sit at 200 under the pinned headers; at x = 0
        // they unpin and it sits at 260, right of them.
        await waitFor(() => expect(setViewportMock).toHaveBeenLastCalledWith({ x: 0, y: 570 / 2, zoom: 1 }, INSTANT));
        expect(setCenterMock).not.toHaveBeenCalled();
      });
    });

    it("a new Story arriving after the opening does not move the view", () => {
      const { rerender } = renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);
      expect(setViewportMock).toHaveBeenCalledTimes(1);

      const live = monthApart();
      live.epics[0].stories.push(makeStory({ id: "story-3", epicId: "epic-1", createdAt: "2026-06-01T00:00:00Z" }));
      flowProbe.measureOnLayout = false;
      rerender(<RoadmapTimeline data={live} insetRight={358} />);
      act(() => measureNodes());

      expect(setViewportMock).toHaveBeenCalledTimes(1);
      expect(fitViewMock).not.toHaveBeenCalled();
      expect(setCenterMock).not.toHaveBeenCalled();
    });

    it("the canvas has no fit of its own, and zooming out stays open to an overview", () => {
      renderWithProviders(<RoadmapTimeline data={oneStory()} insetRight={358} />);

      expect(flowProbe.flow?.fitView).toBeFalsy();
      expect(flowProbe.flow).not.toHaveProperty("fitViewOptions");
      expect(flowProbe.flow).toMatchObject({ minZoom: 0.1, maxZoom: 2 });
      expect(flowProbe.flow).not.toHaveProperty("defaultViewport", TIMELINE_COMPACT_VIEWPORT);
      expect(flowProbe.controls).toMatchObject({ showInteractive: false, showFitView: false });
    });

    it("the zoom controls lie flat at the bottom-left", () => {
      renderWithProviders(<RoadmapTimeline data={oneStory()} insetRight={358} />);

      expect(flowProbe.controls).toMatchObject({ orientation: "horizontal" });
      expect(flowProbe.controls?.position ?? "bottom-left").toBe("bottom-left");
    });

    it("the fit control keeps its name, title and class, and returns to the opening view", async () => {
      renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);
      const user = userEvent.setup();
      setViewportMock.mockClear();

      const fit = screen.getByRole("button", { name: "Fit View" });
      expect(fit).toHaveAttribute("title", "Fit View");
      expect(fit).toHaveClass("react-flow__controls-fitview");
      await user.click(fit);

      expect(setViewportMock).toHaveBeenCalledTimes(1);
      expect(setViewportMock).toHaveBeenCalledWith(OPENING, EASED);
      expect(fitViewMock).not.toHaveBeenCalled();
    });

    it("with the panel hidden, the fit control returns to the opening view without it", async () => {
      const { rerender } = renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);
      rerender(<RoadmapTimeline data={monthApart()} insetRight={0} />);
      const user = userEvent.setup();
      setViewportMock.mockClear();

      await user.click(screen.getByRole("button", { name: "Fit View" }));

      expect(setViewportMock).toHaveBeenCalledWith(OPENING_NO_PANEL, EASED);
    });

    it("hiding the panel returns to the opening view without it when nothing is focused", () => {
      const { rerender } = renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);
      expect(setViewportMock).toHaveBeenCalledTimes(1);

      rerender(<RoadmapTimeline data={monthApart()} insetRight={0} />);

      expect(setViewportMock).toHaveBeenCalledTimes(2);
      expect(setViewportMock).toHaveBeenLastCalledWith(OPENING_NO_PANEL, EASED);
      expect(fitViewMock).not.toHaveBeenCalled();
    });

    it("reopening the panel returns to the first opening view", () => {
      const { rerender } = renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);
      rerender(<RoadmapTimeline data={monthApart()} insetRight={0} />);

      rerender(<RoadmapTimeline data={monthApart()} insetRight={358} />);

      expect(setViewportMock).toHaveBeenLastCalledWith(OPENING, EASED);
    });

    it("a refit the caller asks not to animate is instant", () => {
      const { rerender } = renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);

      rerender(<RoadmapTimeline data={monthApart()} insetRight={0} animateRefit={false} />);

      expect(setViewportMock).toHaveBeenLastCalledWith(OPENING_NO_PANEL, { duration: 0, ease: VIEWPORT_EASE });
    });

    it("(guard: a focused item keeps its place) a panel change with something focused does not refit", () => {
      const { rerender } = renderWithProviders(
        <RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" insetRight={0} />,
      );
      const arrival = setViewportMock.mock.calls.length;

      rerender(<RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" insetRight={358} />);

      expect(setViewportMock).toHaveBeenCalledTimes(arrival);
      expect(fitViewMock).not.toHaveBeenCalled();
    });

    describe("while the view is still the opening", () => {
      // A 1014px pane is the 1280px window with the nav rail pinned.
      const OPENING_NAV_PINNED = { x: 1014 - 358 - 24 - 2836, y: 24 + 48, zoom: 1 };
      beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
      afterEach(() => vi.useRealTimers());

      /** A pan the person makes: React Flow reports it with the gesture's event. */
      function userPans(x: number, y: number) {
        panStoreTo(x, y, 1);
        act(() => (flowProbe.flow?.onMove as (event: unknown, viewport: unknown) => void)(new MouseEvent("mousemove"), { x, y, zoom: 1 }));
      }
      function resizePane(width: number) {
        act(() => {
          flowProbe.store.width = width;
          notifyStore();
        });
        act(() => vi.advanceTimersByTime(100));
      }

      it("closing the panel after a manual pan keeps the view", () => {
        const { rerender } = renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);
        userPans(-1000, 72);
        setViewportMock.mockClear();

        rerender(<RoadmapTimeline data={monthApart()} insetRight={0} />);

        // A refit must not return to the newest Stories once the reader has moved the view.
        expect(setViewportMock).not.toHaveBeenCalled();
      });

      it("closing the panel on a picked Story keeps the pick's view", () => {
        function Harness({ inset, focused }: { inset: number; focused: boolean }) {
          return (
            <RoadmapTimeline
              data={monthApart()}
              insetRight={inset}
              focusedEpicId={focused ? "epic-1" : undefined}
              focusedStoryId={focused ? "story-1" : undefined}
            />
          );
        }
        const { rerender } = renderWithProviders(<Harness inset={358} focused={false} />);
        rerender(<Harness inset={358} focused />);
        setViewportMock.mockClear();

        // The close hides the panel and clears the pick in one render.
        rerender(<Harness inset={0} focused={false} />);

        expect(setViewportMock).not.toHaveBeenCalled();
      });

      it("a keyboard reveal leaves the opening, so the panel closing keeps the view", () => {
        const { rerender } = renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);
        fireEvent.keyDown(document.body, { key: "Tab" });
        act(() => screen.getByTestId("mock-node-story-1").querySelector<HTMLElement>('[role="button"]')!.focus());
        expect(setViewportMock).toHaveBeenCalledTimes(2);
        setViewportMock.mockClear();

        rerender(<RoadmapTimeline data={monthApart()} insetRight={0} />);

        expect(setViewportMock).not.toHaveBeenCalled();
      });

      it("a zoom control leaves the opening, so the panel closing keeps the view", () => {
        const { rerender } = renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);
        act(() => (flowProbe.controls?.onZoomOut as () => void)());
        setViewportMock.mockClear();

        rerender(<RoadmapTimeline data={monthApart()} insetRight={0} />);

        expect(setViewportMock).not.toHaveBeenCalled();
      });

      it("(guard: a move in script is not the person's) a move with no event keeps the opening", () => {
        const { rerender } = renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);
        act(() => (flowProbe.flow?.onMove as (event: unknown, viewport: unknown) => void)(null, OPENING));

        rerender(<RoadmapTimeline data={monthApart()} insetRight={0} />);

        expect(setViewportMock).toHaveBeenLastCalledWith(OPENING_NO_PANEL, EASED);
      });

      it("a pane resize, as pinning the nav rail, re-applies the opening once it settles, at once", () => {
        renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);
        setViewportMock.mockClear();

        act(() => {
          flowProbe.store.width = 1014;
          notifyStore();
        });
        act(() => vi.advanceTimersByTime(99));
        expect(setViewportMock).not.toHaveBeenCalled();
        act(() => vi.advanceTimersByTime(1));

        // The view follows the pane's size, so the newest Stories never slide under the panel.
        expect(setViewportMock).toHaveBeenCalledTimes(1);
        expect(setViewportMock).toHaveBeenCalledWith(OPENING_NAV_PINNED, undefined);
      });

      it("(guard: a resize keeps the reader's place) a pane resize after a manual pan moves nothing", () => {
        renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);
        userPans(-1000, 72);
        setViewportMock.mockClear();

        resizePane(1014);

        expect(setViewportMock).not.toHaveBeenCalled();
      });

      it("Fit View after a manual pan makes the view the opening again, so a resize re-applies it", async () => {
        renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);
        userPans(-1000, 72);
        act(() => screen.getByRole("button", { name: "Fit View" }).click());
        expect(setViewportMock).toHaveBeenLastCalledWith(OPENING, EASED);
        setViewportMock.mockClear();

        resizePane(1014);

        expect(setViewportMock).toHaveBeenCalledWith(OPENING_NAV_PINNED, undefined);
      });

      it("(guard: phones keep their view) a resize on a phone moves nothing", () => {
        renderWithProviders(<RoadmapTimeline data={monthApart()} compact />);

        resizePane(320);

        expect(setViewportMock).not.toHaveBeenCalled();
        expect(setCenterMock).not.toHaveBeenCalled();
      });
    });

    it("on a phone the timeline starts readable at its top-left, with the default fit control", () => {
      renderWithProviders(<RoadmapTimeline data={monthApart()} compact />);

      expect(flowProbe.flow?.fitView).toBeFalsy();
      expect(flowProbe.flow).toMatchObject({ defaultViewport: TIMELINE_COMPACT_VIEWPORT });
      expect(TIMELINE_COMPACT_VIEWPORT).toEqual({ x: 16, y: 56, zoom: 0.9 });
      expect(setViewportMock).not.toHaveBeenCalled();
      expect(flowProbe.controls).toMatchObject({ showInteractive: false, fitViewOptions: { padding: flowFitPadding(0), maxZoom: 1 } });
      expect(flowProbe.controls?.showFitView).not.toBe(false);
      expect(flowProbe.controls).not.toHaveProperty("orientation");
      expect(screen.queryByRole("button", { name: "Fit View" })).not.toBeInTheDocument();
    });

    it("a tile's own button is its one tab stop off a phone", () => {
      const { rerender } = renderWithProviders(<RoadmapTimeline data={oneStory()} />);
      expect(flowProbe.flow).toMatchObject({ nodesFocusable: false });

      rerender(<RoadmapTimeline data={oneStory()} compact />);
      expect(flowProbe.flow?.nodesFocusable).not.toBe(false);
    });

    it("the canvas draws no dot grid", () => {
      renderWithProviders(<RoadmapTimeline data={oneStory()} />);

      expect(flowProbe.background).not.toHaveBeenCalled();
    });
  });

  describe("lane headers", () => {
    const twoLanes = (): RoadmapTimelineResponse => ({
      epics: [
        makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", epicId: "epic-1" })] }),
        makeEpic({ id: "epic-2" }),
      ],
    });
    const pins = () =>
      screen.getAllByTestId("roadmap-timeline-epic-lane").map((header) => header.parentElement!.style.transform);

    it("panned past x = 0, each header slides to stay flush at the pane's left edge", () => {
      renderWithProviders(<RoadmapTimeline data={twoLanes()} />);
      panStoreTo(-600, 300, 1);

      expect(pins()).toEqual(["translate(600px, 0px)", "translate(600px, 0px)"]);
    });

    it("the slide is in flow px, so it follows the zoom", () => {
      renderWithProviders(<RoadmapTimeline data={twoLanes()} />);
      panStoreTo(-300, 300, 0.5);

      expect(pins()).toEqual(["translate(600px, 0px)", "translate(600px, 0px)"]);
    });

    it("(guard: a header at or right of the pane's edge keeps its place) no slide when the pane starts left of x = 0", () => {
      renderWithProviders(<RoadmapTimeline data={twoLanes()} />);
      panStoreTo(24, 300, 1);

      expect(pins()).toEqual(["", ""]);
    });

    it("(guard: phones keep their headers in place) on a phone the headers never pin", () => {
      renderWithProviders(<RoadmapTimeline data={twoLanes()} compact />);
      panStoreTo(-600, 300, 1);

      expect(pins()).toEqual(["", ""]);
    });

    it("the slide rides an opaque wrapper, apart from the lifted header, which stays the one control", () => {
      renderWithProviders(<RoadmapTimeline data={twoLanes()} />);
      panStoreTo(-600, 300, 1);

      const header = screen.getAllByTestId("roadmap-timeline-epic-lane")[0];
      const wrapper = header.parentElement!;
      expect(header).toHaveClass("hover-lift");
      expect(header.style.transform).toBe("");
      expect(header).toHaveAttribute("role", "button");
      expect(header).toHaveAttribute("tabindex", "0");
      expect(wrapper).toHaveClass("bg-card", "rounded-lg");
      expect(wrapper).not.toHaveAttribute("tabindex");
      expect(wrapper).not.toHaveAttribute("role");
      expect(wrapper.parentElement).toHaveAttribute("data-id", "epic-1");
    });

    it("pinned past x = 0, a 12px fade of the card's own colour lies outside the header's right edge; at rest there is none", () => {
      renderWithProviders(<RoadmapTimeline data={twoLanes()} />);
      const fade = () => screen.getAllByTestId("roadmap-timeline-epic-lane")[0].parentElement!.querySelector('[data-testid="roadmap-timeline-pin-fade"]');
      expect(fade()).toBeNull();

      panStoreTo(-600, 300, 1);
      expect(fade()).toHaveClass("w-3", "left-full", "from-card", "to-transparent", "pointer-events-none");
      expect(fade()).toHaveAttribute("aria-hidden", "true");

      panStoreTo(24, 300, 1);
      expect(fade()).toBeNull();
    });

    it("(guard: only the headers pin) a Story tile keeps its place", () => {
      renderWithProviders(<RoadmapTimeline data={twoLanes()} />);
      panStoreTo(-600, 300, 1);

      const tile = screen.getByTestId("roadmap-timeline-story-node");
      expect(tile.style.transform).toBe("");
      expect(tile.parentElement).toHaveAttribute("data-id", "story-1");
    });

    it("a pan restyles only the pin's wrapper: the header inside renders once", () => {
      renderWithProviders(<RoadmapTimeline data={twoLanes()} />);
      const headerRenders = () => renders.badges.filter((id) => id === "roadmap-timeline-epic-priority-badge").length;
      const atOpening = headerRenders();

      panStoreTo(-600, 300, 1);
      panStoreTo(-700, 300, 1);
      panStoreTo(-350, 300, 0.5);

      expect(pins()).toEqual(["translate(700px, 0px)", "translate(700px, 0px)"]);
      expect(headerRenders()).toBe(atOpening);
    });

    it("(guard: the pin keeps the header's click) a pinned header still focuses its Epic on a click", async () => {
      const onFocusChange = vi.fn();
      renderWithProviders(<RoadmapTimeline data={twoLanes()} onFocusChange={onFocusChange} />);
      panStoreTo(-600, 300, 1);

      await userEvent.setup().click(screen.getAllByTestId("roadmap-timeline-epic-lane")[1]);

      expect(onFocusChange).toHaveBeenCalledWith("epic-2");
    });
  });

  describe("axis row", () => {
    const band = () => screen.getByTestId("roadmap-timeline-axis-band");
    const ticks = () => screen.getAllByTestId("roadmap-timeline-axis-tick");
    const caption = () => screen.getByTestId("roadmap-timeline-axis-caption").parentElement!;

    it("scrolled below its place, the band and its ticks slide to stay flush at the pane's top", () => {
      renderWithProviders(<RoadmapTimeline data={eightLanes()} />);
      // The pane's top at flow y 300; the band's own top is at TIMELINE_AXIS_BAND_TOP.
      panStoreTo(24, -300, 1);

      const down = `translate(0px, ${300 - TIMELINE_AXIS_BAND_TOP}px)`;
      expect(band().style.transform).toBe(down);
      expect(new Set(ticks().map((t) => t.style.transform))).toEqual(new Set([down]));
      expect(caption().style.transform).toBe(down);
    });

    it("the caption pins to the corner where the pinned row meets the pinned headers", () => {
      renderWithProviders(<RoadmapTimeline data={eightLanes()} />);
      panStoreTo(-600, -300, 1);

      expect(caption().style.transform).toBe(`translate(600px, ${300 - TIMELINE_AXIS_BAND_TOP}px)`);
      expect(band().style.transform).toBe(`translate(0px, ${300 - TIMELINE_AXIS_BAND_TOP}px)`);
    });

    it("the slide is in flow px, so it follows the zoom", () => {
      renderWithProviders(<RoadmapTimeline data={eightLanes()} />);
      panStoreTo(-300, -150, 0.5);

      expect(caption().style.transform).toBe(`translate(600px, ${300 - TIMELINE_AXIS_BAND_TOP}px)`);
    });

    it("a pan restyles only the caption's corner: the caption inside renders once", () => {
      renderWithProviders(<RoadmapTimeline data={eightLanes()} />);
      const atOpening = renders.captions;

      panStoreTo(-600, -300, 1);
      panStoreTo(-650, -320, 1);

      expect(caption().style.transform).toBe(`translate(650px, ${320 - TIMELINE_AXIS_BAND_TOP}px)`);
      expect(renders.captions).toBe(atOpening);
    });

    it("(guard: the row at its place keeps it) no slide while the pane's top is above the band", () => {
      renderWithProviders(<RoadmapTimeline data={eightLanes()} />);
      panStoreTo(24, -TIMELINE_AXIS_BAND_TOP, 1);

      expect(band().style.transform).toBe("");
      expect(caption().style.transform).toBe("");
    });

    it("(guard: phones keep their axis in place) on a phone the row never pins", () => {
      renderWithProviders(<RoadmapTimeline data={eightLanes()} compact />);
      panStoreTo(-600, -300, 1);

      expect(band().style.transform).toBe("");
      expect(caption().style.transform).toBe("");
      expect(ticks()[0].style.transform).toBe("");
    });

    it("the band and the caption's corner are opaque, the corner as wide as the headers", () => {
      renderWithProviders(<RoadmapTimeline data={eightLanes()} />);

      expect(band()).toHaveClass("bg-card");
      expect(caption()).toHaveClass("bg-card", "w-[240px]");
      expect(band().parentElement).toHaveAttribute("data-id", "axis:band");
    });
  });

  describe("lane focus", () => {
    function Harness(props: { compact?: boolean }) {
      const [focus, setFocus] = useState<{ epicId: string; storyId?: string } | null>(null);
      return (
        <RoadmapTimeline
          data={eightLanes()}
          insetRight={358}
          compact={props.compact}
          focusedEpicId={focus?.epicId}
          focusedStoryId={focus?.storyId}
          onFocusChange={(epicId, storyId) => setFocus({ epicId, storyId })}
        />
      );
    }
    const lane = (id: string) => screen.getByTestId(`mock-node-${id}`).querySelector<HTMLElement>('[role="button"]')!;

    it("clicking a pinned Epic name whose row is in view moves nothing", async () => {
      renderWithProviders(<Harness />);
      panStoreTo(-1500, 48, 1);
      setViewportMock.mockClear();

      await userEvent.setup().click(lane("epic-2"));

      expect(setViewportMock).not.toHaveBeenCalled();
      expect(setCenterMock).not.toHaveBeenCalled();
    });

    it("clicking an Epic name below the fold steps its row into view, eased, keeping x", async () => {
      renderWithProviders(<Harness />);
      panStoreTo(-1500, 48, 1);
      setViewportMock.mockClear();

      await userEvent.setup().click(lane("epic-8"));

      expect(setViewportMock).toHaveBeenCalledTimes(1);
      expect(setViewportMock).toHaveBeenCalledWith({ x: -1500, y: CLEAR_BOTTOM - (7 * TIMELINE_LANE_HEIGHT + 58), zoom: 1 }, EASED);
      expect(setCenterMock).not.toHaveBeenCalled();
    });

    it("Enter on an Epic name steps its row into view at once", async () => {
      renderWithProviders(<Harness />);
      panStoreTo(-1500, 48, 1);
      setViewportMock.mockClear();
      const user = userEvent.setup();

      act(() => lane("epic-8").focus());
      await user.keyboard("{Enter}");

      await waitFor(() =>
        expect(setViewportMock).toHaveBeenLastCalledWith({ x: -1500, y: CLEAR_BOTTOM - (7 * TIMELINE_LANE_HEIGHT + 58), zoom: 1 }, INSTANT),
      );
      expect(setCenterMock).not.toHaveBeenCalled();
    });

    it("(guard: a Story pick keeps the centring) clicking a Story centres it", async () => {
      renderWithProviders(<Harness />);
      panStoreTo(-1500, 48, 1);

      await userEvent.setup().click(screen.getByTestId("mock-node-story-2"));

      expect(setViewportMock).toHaveBeenLastCalledWith({ x: (1216 - 358) / 2 - 2660, y: 570 / 2, zoom: 1 }, EASED);
      expect(setCenterMock).not.toHaveBeenCalled();
    });
  });

  describe("viewport ready", () => {
    const ready = () => screen.getByTestId("roadmap-timeline-container").getAttribute("data-viewport-ready");

    it("is false until the opening is applied, then true", () => {
      flowProbe.store.width = 0;
      const { rerender } = renderWithProviders(<RoadmapTimeline data={eightLanes()} insetRight={358} />);
      expect(ready()).toBe("false");

      flowProbe.store.width = 1216;
      rerender(<RoadmapTimeline data={eightLanes()} insetRight={358} />);

      expect(setViewportMock).toHaveBeenCalledTimes(1);
      expect(ready()).toBe("true");
    });

    it("an arrival with a Story is ready once its pan has landed", async () => {
      let land: (done: boolean) => void = () => {};
      setViewportMock.mockImplementation(() => new Promise<boolean>((resolve) => (land = resolve)));
      renderWithProviders(<RoadmapTimeline data={eightLanes()} focusedEpicId="epic-1" focusedStoryId="story-2" insetRight={358} />);
      expect(setViewportMock).toHaveBeenCalledTimes(1);
      expect(ready()).toBe("false");

      await act(async () => land(true));

      expect(ready()).toBe("true");
    });

    it("an arrival with an Epic alone is ready once its row's step has landed", async () => {
      let land: (done: boolean) => void = () => {};
      const move = setViewportMock.getMockImplementation()!;
      setViewportMock.mockImplementationOnce(move).mockImplementationOnce((viewport: { x: number; y: number; zoom: number }) => {
        void move(viewport);
        return new Promise<boolean>((resolve) => (land = resolve));
      });
      renderWithProviders(<RoadmapTimeline data={eightLanes()} focusedEpicId="epic-8" insetRight={358} />);
      expect(setViewportMock).toHaveBeenCalledTimes(2);
      expect(ready()).toBe("false");

      await act(async () => land(true));

      expect(ready()).toBe("true");
    });

    it("(guard: a live update keeps it) stays true through a live update", () => {
      const { rerender } = renderWithProviders(<RoadmapTimeline data={eightLanes()} insetRight={358} />);
      const live = eightLanes();
      live.epics[1].stories.push(makeStory({ id: "story-9", epicId: "epic-2", createdAt: "2026-06-01T00:00:00Z" }));
      flowProbe.measureOnLayout = false;

      rerender(<RoadmapTimeline data={live} insetRight={358} />);

      expect(ready()).toBe("true");
    });

    it("on a phone it is true once the viewport is ready, its default being the opening", () => {
      renderWithProviders(<RoadmapTimeline data={eightLanes()} compact />);

      expect(setViewportMock).not.toHaveBeenCalled();
      expect(ready()).toBe("true");
    });

    it("on a phone an arrival with a focus is ready once its pan has landed", async () => {
      let land: (done: boolean) => void = () => {};
      setCenterMock.mockImplementation(() => new Promise<boolean>((resolve) => (land = resolve)));
      renderWithProviders(<RoadmapTimeline data={eightLanes()} focusedEpicId="epic-1" focusedStoryId="story-2" compact />);
      expect(setCenterMock).toHaveBeenCalledTimes(1);
      expect(ready()).toBe("false");

      await act(async () => land(true));

      expect(ready()).toBe("true");
    });

    it("stays true when a phone widens into the tablet or desktop tier", () => {
      const { rerender } = renderWithProviders(<RoadmapTimeline data={eightLanes()} compact />);
      expect(ready()).toBe("true");

      rerender(<RoadmapTimeline data={eightLanes()} />);

      expect(ready()).toBe("true");
    });

    it("Fit View after an arrival pan that never landed makes it ready once the fit lands", async () => {
      // A drag cuts off an eased arrival pan, whose promise then never resolves.
      setViewportMock.mockImplementationOnce(() => new Promise<boolean>(() => {}));
      setCenterMock.mockImplementation(() => new Promise<boolean>(() => {}));
      const { rerender } = renderWithProviders(
        <RoadmapTimeline data={eightLanes()} focusedEpicId="epic-1" focusedStoryId="story-2" insetRight={358} />,
      );
      rerender(<RoadmapTimeline data={eightLanes()} insetRight={358} />);
      expect(ready()).toBe("false");

      await act(async () => screen.getByRole("button", { name: "Fit View" }).click());

      expect(setViewportMock).toHaveBeenLastCalledWith(EIGHT_LANES_OPENING, EASED);
      expect(ready()).toBe("true");
    });
  });

  describe("focus reveal", () => {
    const nodeButton = (id: string) =>
      screen.getByTestId(`mock-node-${id}`).querySelector<HTMLElement>('[role="button"]')!;
    function keyboardFocus(el: HTMLElement) {
      fireEvent.keyDown(document.body, { key: "Tab" });
      act(() => el.focus());
    }

    // The axis band at its own place (y ≥ 48 at 100%): the clear area is 24..834 by 24..505.
    function renderPanned(props: { compact?: boolean } = {}, at: [number, number] = [-1500, 48]) {
      renderWithProviders(<RoadmapTimeline data={eightLanes()} insetRight={358} {...props} />);
      panStoreTo(at[0], at[1], 1);
      setViewportMock.mockClear();
    }

    it("a tile focused from the keyboard past the panel moves fully into the clear area at once", () => {
      renderPanned();

      keyboardFocus(nodeButton("story-2"));

      // Screen 1160..1336 and 48..98.
      expect(setViewportMock).toHaveBeenCalledTimes(1);
      expect(setViewportMock).toHaveBeenCalledWith({ x: 1216 - 358 - 24 - 2836, y: 48, zoom: 1 }, INSTANT);
    });

    it("a tile focused under the pinned headers moves right of them", () => {
      renderPanned();

      keyboardFocus(nodeButton("story-1"));

      // x 260 sits at screen -1240; at x = 0 the headers unpin and it sits at 260.
      expect(setViewportMock).toHaveBeenCalledWith({ x: 0, y: 48, zoom: 1 }, INSTANT);
    });

    it("a lane header focused below the fold moves up PAD above the zoom controls and keeps its place sideways", () => {
      renderPanned();

      keyboardFocus(nodeButton("epic-8"));

      expect(setViewportMock).toHaveBeenCalledWith({ x: -1500, y: CLEAR_BOTTOM - (7 * TIMELINE_LANE_HEIGHT + 58), zoom: 1 }, INSTANT);
    });

    it("a lane header focused under the pinned axis band moves down below it", () => {
      // The fourth header, y 288..346, sits at screen -12..46 under the band pinned over 0..40.
      renderPanned({}, [-1500, -300]);

      keyboardFocus(nodeButton("epic-4"));

      expect(setViewportMock).toHaveBeenCalledWith({ x: -1500, y: 40 + 24 - 3 * TIMELINE_LANE_HEIGHT, zoom: 1 }, INSTANT);
    });

    it("(guard: an item in view stays put) focusing a pinned header already in view does not move the view", () => {
      renderPanned();

      keyboardFocus(nodeButton("epic-1"));

      expect(setViewportMock).not.toHaveBeenCalled();
    });

    describe("without a key", () => {
      let nowSpy: MockInstance<() => number> | undefined;
      afterEach(() => nowSpy?.mockRestore());

      it("a focus with no recent press, as from a script or assistive technology, reveals too", () => {
        renderPanned();
        // The last input, the pointerdown before each test, is now 2s old.
        const later = Date.now() + 2000;
        nowSpy = vi.spyOn(Date, "now").mockReturnValue(later);

        act(() => nodeButton("story-2").focus());

        expect(setViewportMock).toHaveBeenCalledWith({ x: 1216 - 358 - 24 - 2836, y: 48, zoom: 1 }, EASED);
      });
    });

    it("(guard: a click's own pan stays the only move) a focus right after a pointerdown does not move the view", () => {
      renderPanned();

      fireEvent.pointerDown(nodeButton("story-2"));
      act(() => nodeButton("story-2").focus());

      expect(setViewportMock).not.toHaveBeenCalled();
    });

    it("(guard: phones keep React Flow's own focus handling) on a phone focus never moves the view", () => {
      renderPanned({ compact: true });

      keyboardFocus(nodeButton("story-2"));

      expect(setViewportMock).not.toHaveBeenCalled();
    });

    it("(guard: only tiles and headers reveal) focusing the fit control does not move the view", () => {
      renderPanned();

      keyboardFocus(screen.getByRole("button", { name: "Fit View" }));

      expect(setViewportMock).not.toHaveBeenCalled();
    });
  });

  describe("blocked/stalled risk badges", () => {
    it("shows the blocked badge and data-risk=blocked for a blocked Story, no stalled badge", () => {
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({
            id: "epic-1",
            stories: [makeStory({ id: "story-1", readiness: "BLOCKED", stalled: false })],
          }),
        ],
      };
      renderWithProviders(<RoadmapTimeline data={data} />);

      expect(screen.getByTestId("roadmap-timeline-story-blocked-badge")).toBeInTheDocument();
      expect(screen.queryByTestId("roadmap-timeline-story-stalled-badge")).not.toBeInTheDocument();
      expect(screen.getByTestId("roadmap-timeline-story-node")).toHaveAttribute("data-risk", "blocked");
    });

    it("shows the stalled badge and data-risk=stalled for a stalled Story, no blocked badge", () => {
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({
            id: "epic-1",
            stories: [makeStory({ id: "story-1", readiness: "READY", stalled: true })],
          }),
        ],
      };
      renderWithProviders(<RoadmapTimeline data={data} />);

      expect(screen.getByTestId("roadmap-timeline-story-stalled-badge")).toBeInTheDocument();
      expect(screen.queryByTestId("roadmap-timeline-story-blocked-badge")).not.toBeInTheDocument();
      expect(screen.getByTestId("roadmap-timeline-story-node")).toHaveAttribute("data-risk", "stalled");
    });

    it("shows both badges and data-risk=blocked-stalled for a Story that is both", () => {
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({
            id: "epic-1",
            stories: [makeStory({ id: "story-1", readiness: "BLOCKED", stalled: true })],
          }),
        ],
      };
      renderWithProviders(<RoadmapTimeline data={data} />);

      expect(screen.getByTestId("roadmap-timeline-story-blocked-badge")).toBeInTheDocument();
      expect(screen.getByTestId("roadmap-timeline-story-stalled-badge")).toBeInTheDocument();
      expect(screen.getByTestId("roadmap-timeline-story-node")).toHaveAttribute("data-risk", "blocked-stalled");
    });

    it("a Story that is both blocked and stalled keeps one row: its priority shrinks to the icon, named for assistive technology", () => {
      const data: RoadmapTimelineResponse = {
        epics: [makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", priority: "high", readiness: "BLOCKED", stalled: true })] })],
      };
      renderWithProviders(<RoadmapTimeline data={data} />);

      const priority = screen.getByTestId("roadmap-timeline-story-priority-badge");
      expect(priority).toHaveTextContent("High");
      expect(priority.querySelector(".sr-only")).toHaveTextContent("High");
      expect(priority.parentElement).not.toHaveClass("flex-wrap");
    });

    it("with one risk badge or none the priority keeps its visible label", () => {
      const data: RoadmapTimelineResponse = {
        epics: [makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", priority: "high", readiness: "BLOCKED", stalled: false })] })],
      };
      renderWithProviders(<RoadmapTimeline data={data} />);

      expect(screen.getByTestId("roadmap-timeline-story-priority-badge").querySelector(".sr-only")).toBeNull();
    });

    it("shows neither badge and data-risk=none for an on-track Story", () => {
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({
            id: "epic-1",
            stories: [makeStory({ id: "story-1", readiness: "READY", stalled: false })],
          }),
        ],
      };
      renderWithProviders(<RoadmapTimeline data={data} />);

      expect(screen.queryByTestId("roadmap-timeline-story-blocked-badge")).not.toBeInTheDocument();
      expect(screen.queryByTestId("roadmap-timeline-story-stalled-badge")).not.toBeInTheDocument();
      expect(screen.getByTestId("roadmap-timeline-story-node")).toHaveAttribute("data-risk", "none");
    });

    it("aggregates risk onto the Epic lane node from its Stories", () => {
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({
            id: "epic-1",
            stalled: false,
            stories: [makeStory({ id: "story-1", readiness: "BLOCKED", stalled: true })],
          }),
        ],
      };
      renderWithProviders(<RoadmapTimeline data={data} />);

      expect(screen.getByTestId("roadmap-timeline-epic-blocked-badge")).toBeInTheDocument();
      expect(screen.getByTestId("roadmap-timeline-epic-stalled-badge")).toBeInTheDocument();
      expect(screen.getByTestId("roadmap-timeline-epic-lane")).toHaveAttribute("data-risk", "blocked-stalled");
    });
  });

  describe("axis", () => {
    function monthApart(): RoadmapTimelineResponse {
      return {
        epics: [
          makeEpic({
            id: "epic-1",
            stories: [
              makeStory({ id: "story-1", epicId: "epic-1", createdAt: "2026-04-01T00:00:00Z" }),
              makeStory({ id: "story-2", epicId: "epic-1", createdAt: "2026-05-01T00:00:00Z" }),
            ],
          }),
        ],
      };
    }

    it("the axis renders a caption and its ticks", () => {
      renderWithProviders(<RoadmapTimeline data={monthApart()} />);

      expect(screen.getByTestId("roadmap-timeline-axis-caption")).toHaveTextContent("Created");
      expect(screen.getAllByTestId("roadmap-timeline-axis-tick").length).toBeGreaterThanOrEqual(1);
    });

    it("(guard: a tick never reaches the lane or Story branch) clicking a tick focuses nothing", async () => {
      const onFocusChange = vi.fn();
      renderWithProviders(<RoadmapTimeline data={monthApart()} onFocusChange={onFocusChange} />);
      const user = userEvent.setup();

      const tick = screen.getAllByTestId("roadmap-timeline-axis-tick")[0];
      await user.click(tick.closest<HTMLElement>('[data-testid^="mock-node-"]')!);
      await user.click(screen.getByTestId("roadmap-timeline-axis-caption"));

      expect(onFocusChange).not.toHaveBeenCalled();
    });
  });

  describe("tiles", () => {
    function blockedBacklog(): RoadmapTimelineResponse {
      return {
        epics: [
          makeEpic({
            id: "epic-1",
            title: "Payments Overhaul",
            stage: "in_progress",
            stories: [
              makeStory({ id: "story-1", epicId: "epic-1", title: "Add refund flow", readiness: "BLOCKED", stalled: true }),
            ],
          }),
        ],
      };
    }

    it("a tile is a tint with a 1px edge in its own tone, and one tooltip", () => {
      renderWithProviders(<RoadmapTimeline data={blockedBacklog()} />);
      const lane = screen.getByTestId("roadmap-timeline-epic-lane");
      const marker = screen.getByTestId("roadmap-timeline-story-node");

      for (const [tile, fill, edge] of [
        [lane, "bg-tint-status-info", "border-status-info"],
        [marker, "bg-well", "border-status-neutral"],
      ] as const) {
        // Priority, Blocked and Stalled all show here, and none adds a native tooltip over the preview.
        expect(tile.querySelectorAll("[data-testid$='-badge']")).toHaveLength(3);
        expect(tile).not.toHaveAttribute("title");
        expect(tile.querySelectorAll("[title]")).toHaveLength(0);
        expect(tile).toHaveClass(fill, "border", edge);
        expect(tile).not.toHaveClass("border-2", "shadow-sm");
        expect([...tile.classList].filter((c) => c.startsWith("border"))).toEqual(["border", edge]);
        expect([...tile.classList].filter((c) => c.includes("/"))).toEqual([]);
      }
    });

    it("a focused tile rings in iris offset in the canvas tone", () => {
      renderWithProviders(<RoadmapTimeline data={blockedBacklog()} focusedEpicId="epic-1" focusedStoryId="story-1" />);

      for (const tile of [screen.getByTestId("roadmap-timeline-epic-lane"), screen.getByTestId("roadmap-timeline-story-node")]) {
        expect(tile).toHaveClass("ring-2", "ring-ring", "ring-offset-2", "ring-offset-card");
        expect(tile).not.toHaveClass("ring-offset-1");
      }
    });

    it("a tile's badges share their own row under the title", () => {
      renderWithProviders(<RoadmapTimeline data={blockedBacklog()} />);

      const marker = screen.getByTestId("roadmap-timeline-story-node");
      const priority = screen.getByTestId("roadmap-timeline-story-priority-badge");
      const row = priority.parentElement;
      expect(screen.getByTestId("roadmap-timeline-story-blocked-badge").parentElement).toBe(row);
      expect(screen.getByTestId("roadmap-timeline-story-stalled-badge").parentElement).toBe(row);
      const title = marker.querySelector("span.truncate")!;
      expect(title).toHaveTextContent("Add refund flow");
      expect(title.parentElement).not.toBe(row);
      expect(row).not.toBe(marker);

      const laneRow = screen.getByTestId("roadmap-timeline-epic-priority-badge").parentElement;
      expect(screen.getByTestId("roadmap-timeline-epic-blocked-badge").parentElement).toBe(laneRow);
      expect(laneRow).not.toBe(screen.getByTestId("roadmap-timeline-epic-lane"));
    });
  });
});
