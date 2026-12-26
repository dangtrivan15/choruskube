import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentType, type ReactNode } from "react";
import { renderWithProviders } from "@/__tests__/test-utils";
import type { RoadmapTimelineResponse, TimelineEpicSummary, TimelineStorySummary } from "@/lib/types";
import { TIMELINE_AXIS_ORIGIN_X, TIMELINE_LANE_HEIGHT } from "@/lib/timelineLayout";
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

function measureNodes() {
  for (const [id, node] of flowProbe.store.nodeLookup) {
    const type = (flowProbe.flow?.nodes as { id: string; type: string }[]).find((n) => n.id === id)!.type;
    node.measured = MEASURED[type];
  }
  flowProbe.listeners.forEach((notify) => notify());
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
      nodes: { id: string; type: string; position: { x: number; y: number }; data: unknown }[];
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
            { position: n.position, measured: flowProbe.measureOnLayout ? MEASURED[n.type] : { width: 0, height: 0 } },
          ]),
        );
        flowProbe.listeners.forEach((notify) => notify());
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
                <Comp id={n.id} data={n.data} />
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
  fitViewMock.mockReset();
  setViewportMock.mockReset();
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
  fireEvent.pointerDown(document);
});

const EASED = { duration: VIEWPORT_DURATION_MS, ease: VIEWPORT_EASE };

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
    // range to scale against); lane index 0 ⇒ y=0.
    expect(setCenterMock).toHaveBeenCalledWith(TIMELINE_AXIS_ORIGIN_X, 0, { zoom: 1, ...EASED });
  });

  it("centers on the focused Epic's lane when only an epicId is focused (no Story)", async () => {
    const data: RoadmapTimelineResponse = {
      epics: [makeEpic({ id: "epic-1" }), makeEpic({ id: "epic-2" })],
    };
    renderWithProviders(<RoadmapTimeline data={data} focusedEpicId="epic-2" />);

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

      expect(setCenterMock).toHaveBeenCalledWith(TIMELINE_AXIS_ORIGIN_X + 179, 0, { zoom: 1, ...EASED });
    });

    it("a keyboard activation moves the view at once", async () => {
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

      screen.getByTestId("roadmap-timeline-epic-lane").focus();
      await user.keyboard("{Enter}");

      await waitFor(() => expect(setCenterMock).toHaveBeenCalledTimes(1));
      expect(setCenterMock).toHaveBeenLastCalledWith(0, 0, { zoom: 1, duration: 0, ease: VIEWPORT_EASE });
    });

    it("a live update does not move the view", () => {
      const { rerender } = renderWithProviders(
        <RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" focusedStoryId="story-1" />,
      );
      expect(setCenterMock).toHaveBeenCalledTimes(1);

      rerender(<RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" focusedStoryId="story-1" />);
      expect(setCenterMock).toHaveBeenCalledTimes(1);
    });

    it("(guard: a cleared focus forgets the item it centred) clearing the focus and choosing the same item again centres it again", () => {
      const { rerender } = renderWithProviders(
        <RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" focusedStoryId="story-1" />,
      );
      rerender(<RoadmapTimeline data={oneStory()} />);
      rerender(<RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" focusedStoryId="story-1" />);

      expect(setCenterMock).toHaveBeenCalledTimes(2);
    });

    // Two Stories a month apart span the whole 2400px axis: bounds x 0..2836, y -40..58, so the fit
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
    // Right-aligned PAD left of the panel at 100%, the axis row PAD from the top.
    const OPENING = { x: 1216 - 358 - 24 - 2836, y: 24 + 40, zoom: 1 };
    const OPENING_NO_PANEL = { x: 1216 - 24 - 2836, y: 24 + 40, zoom: 1 };

    it("opens at 100% on the newest Stories once the canvas is measured, at once", () => {
      renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);

      expect(setViewportMock).toHaveBeenCalledTimes(1);
      expect(setViewportMock).toHaveBeenCalledWith(OPENING, undefined);
      expect(fitViewMock).not.toHaveBeenCalled();
      expect(setCenterMock).not.toHaveBeenCalled();
    });

    it("a roadmap that fits readably opens on the whole of it", () => {
      // One Story: bounds 436×98 fit at 100%, centred on the pane (React Flow's fit beside the panel).
      renderWithProviders(<RoadmapTimeline data={oneStory()} insetRight={358} />);

      expect(setViewportMock).toHaveBeenCalledWith({ x: (1216 - 436) / 2, y: (570 - 98) / 2 + 40, zoom: 1 }, undefined);
    });

    it("opens just far enough down to show the newest Story's lane", () => {
      // The newest Story is in the eighth lane, its row at y 672..730, below a 570px pane.
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", epicId: "epic-1", createdAt: "2026-04-01T00:00:00Z" })] }),
          ...Array.from({ length: 6 }, (_, i) => makeEpic({ id: `epic-${i + 2}` })),
          makeEpic({ id: "epic-8", stories: [makeStory({ id: "story-8", epicId: "epic-8", createdAt: "2026-05-01T00:00:00Z" })] }),
        ],
      };
      renderWithProviders(<RoadmapTimeline data={data} insetRight={358} />);

      expect(setViewportMock).toHaveBeenCalledWith({ x: OPENING.x, y: 570 - 24 - (7 * TIMELINE_LANE_HEIGHT + 58), zoom: 1 }, undefined);
    });

    it("waits for the pane and its nodes to be measured", () => {
      flowProbe.store.width = 0;
      const { rerender } = renderWithProviders(<RoadmapTimeline data={monthApart()} insetRight={358} />);
      expect(setViewportMock).not.toHaveBeenCalled();

      flowProbe.store.width = 1216;
      rerender(<RoadmapTimeline data={monthApart()} insetRight={358} />);

      expect(setViewportMock).toHaveBeenCalledWith(OPENING, undefined);
    });

    it("an arrival with a focus is placed by the pan to it alone", () => {
      renderWithProviders(
        <RoadmapTimeline data={monthApart()} focusedEpicId="epic-1" focusedStoryId="story-1" insetRight={358} />,
      );

      expect(setCenterMock).toHaveBeenCalledTimes(1);
      expect(setViewportMock).not.toHaveBeenCalled();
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

      rerender(<RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" insetRight={358} />);

      expect(setViewportMock).not.toHaveBeenCalled();
      expect(fitViewMock).not.toHaveBeenCalled();
    });

    it("on a phone the timeline starts readable at its top-left, with the default fit control", () => {
      renderWithProviders(<RoadmapTimeline data={monthApart()} compact />);

      expect(flowProbe.flow?.fitView).toBeFalsy();
      expect(flowProbe.flow).toMatchObject({ defaultViewport: TIMELINE_COMPACT_VIEWPORT });
      expect(TIMELINE_COMPACT_VIEWPORT).toEqual({ x: 16, y: 56, zoom: 0.9 });
      expect(setViewportMock).not.toHaveBeenCalled();
      expect(flowProbe.controls).toMatchObject({ showInteractive: false, fitViewOptions: { padding: flowFitPadding(0), maxZoom: 1 } });
      expect(flowProbe.controls?.showFitView).not.toBe(false);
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
      flowProbe.store.transform = [-600, 0, 1];
      renderWithProviders(<RoadmapTimeline data={twoLanes()} />);

      expect(pins()).toEqual(["translateX(600px)", "translateX(600px)"]);
    });

    it("the slide is in flow px, so it follows the zoom", () => {
      flowProbe.store.transform = [-300, 0, 0.5];
      renderWithProviders(<RoadmapTimeline data={twoLanes()} />);

      expect(pins()).toEqual(["translateX(600px)", "translateX(600px)"]);
    });

    it("(guard: a header at or right of the pane's edge keeps its place) no slide when the pane starts left of x = 0", () => {
      flowProbe.store.transform = [24, 0, 1];
      renderWithProviders(<RoadmapTimeline data={twoLanes()} />);

      expect(pins()).toEqual(["", ""]);
    });

    it("(guard: phones keep their headers in place) on a phone the headers never pin", () => {
      flowProbe.store.transform = [-600, 0, 1];
      renderWithProviders(<RoadmapTimeline data={twoLanes()} compact />);

      expect(pins()).toEqual(["", ""]);
    });

    it("the slide rides an opaque wrapper, apart from the lifted header, which stays the one control", () => {
      flowProbe.store.transform = [-600, 0, 1];
      renderWithProviders(<RoadmapTimeline data={twoLanes()} />);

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

    it("(guard: only the headers pin) a Story tile keeps its place", () => {
      flowProbe.store.transform = [-600, 0, 1];
      renderWithProviders(<RoadmapTimeline data={twoLanes()} />);

      const tile = screen.getByTestId("roadmap-timeline-story-node");
      expect(tile.style.transform).toBe("");
      expect(tile.parentElement).toHaveAttribute("data-id", "story-1");
    });

    it("(guard: the pin keeps the header's click) a pinned header still focuses its Epic on a click", async () => {
      flowProbe.store.transform = [-600, 0, 1];
      const onFocusChange = vi.fn();
      renderWithProviders(<RoadmapTimeline data={twoLanes()} onFocusChange={onFocusChange} />);

      await userEvent.setup().click(screen.getAllByTestId("roadmap-timeline-epic-lane")[1]);

      expect(onFocusChange).toHaveBeenCalledWith("epic-2");
    });
  });

  describe("focus reveal", () => {
    // Story 2 sits at x 2660; eight lanes put the last header at y 672..730.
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
    const nodeButton = (id: string) =>
      screen.getByTestId(`mock-node-${id}`).querySelector<HTMLElement>('[role="button"]')!;
    function keyboardFocus(el: HTMLElement) {
      fireEvent.keyDown(document.body, { key: "Tab" });
      act(() => el.focus());
    }
    const INSTANT = { duration: 0, ease: VIEWPORT_EASE };

    function renderPanned(props: { compact?: boolean } = {}) {
      renderWithProviders(<RoadmapTimeline data={eightLanes()} insetRight={358} {...props} />);
      // The mocked store doesn't follow the opening; the view is wherever this sets it.
      flowProbe.store.transform = [-1500, 0, 1];
      setViewportMock.mockClear();
    }

    it("a tile focused from the keyboard past the panel moves fully into the clear area at once", () => {
      renderPanned();

      keyboardFocus(nodeButton("story-2"));

      // Screen 1160..1336 and 0..50; the clear area is 24..834 by 24..546.
      expect(setViewportMock).toHaveBeenCalledTimes(1);
      expect(setViewportMock).toHaveBeenCalledWith({ x: 1216 - 358 - 24 - 2836, y: 24, zoom: 1 }, INSTANT);
    });

    it("a tile focused under the pinned headers moves right of them", () => {
      renderPanned();
      flowProbe.store.transform = [-1500, 30, 1];

      keyboardFocus(nodeButton("story-1"));

      // x 260 sits at screen -1240; at x = 0 the headers unpin and it sits at 260.
      expect(setViewportMock).toHaveBeenCalledWith({ x: 0, y: 30, zoom: 1 }, INSTANT);
    });

    it("a lane header focused below the fold moves up and keeps its place sideways", () => {
      renderPanned();

      keyboardFocus(nodeButton("epic-8"));

      expect(setViewportMock).toHaveBeenCalledWith({ x: -1500, y: 570 - 24 - (7 * TIMELINE_LANE_HEIGHT + 58), zoom: 1 }, INSTANT);
    });

    it("(guard: an item in view stays put) focusing a pinned header already in view does not move the view", () => {
      renderPanned();
      flowProbe.store.transform = [-1500, 30, 1];

      keyboardFocus(nodeButton("epic-1"));

      expect(setViewportMock).not.toHaveBeenCalled();
    });

    it("(guard: a click's own pan stays the only move) a pointer focus does not move the view", () => {
      renderPanned();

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
        expect(tile).not.toHaveAttribute("title");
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
