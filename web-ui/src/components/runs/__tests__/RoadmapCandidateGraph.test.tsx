import { describe, it, expect, vi, beforeEach } from "vitest";
import { act } from "react";
import { screen, waitFor } from "@testing-library/react";
import type { ComponentType, CSSProperties, ReactNode } from "react";
import { renderWithProviders } from "@/__tests__/test-utils";
import { candidateDocToGraph } from "@/lib/roadmapCandidateGraph";
import { ROADMAP_EDGE_STYLES } from "@/lib/roadmapEdgeStyles";
import type { RoadmapCandidatesDocument } from "@/lib/types";

// Capture the flow's connect/delete handlers so the test can drive them
// directly — real ReactFlow's pointer-driven connect/select doesn't run under
// happy-dom (see RoadmapGraph.test.tsx for the same mocking rationale).
const flow = vi.hoisted(() => ({
  onConnect: undefined as ((c: { source: string; target: string }) => void) | undefined,
  onEdgesDelete: undefined as ((e: { id: string }[]) => void) | undefined,
  // Raw edges as passed to ReactFlow, captured (rather than read off the
  // rendered mock BaseEdge, which only forwards a truthy marker-end marker
  // string) so a test can assert on the real markerEnd.color value the
  // component computed.
  edges: [] as { id: string; markerEnd?: unknown }[],
  lastFlowProps: undefined as { fitViewOptions?: unknown } | undefined,
  lastControlsProps: undefined as { fitViewOptions?: unknown } | undefined,
  background: vi.fn(() => null),
}));

vi.mock("@xyflow/react", () => ({
  ReactFlow: (props: {
    nodes: { id: string; type: string; data: unknown }[];
    edges: { id: string; type: string; data: unknown; markerEnd?: unknown; source: string; target: string }[];
    nodeTypes: Record<string, ComponentType<{ id: string; data: unknown; selected: boolean }>>;
    edgeTypes: Record<
      string,
      ComponentType<{ id: string; data: unknown; markerEnd?: unknown; sourceX: number; sourceY: number; targetX: number; targetY: number }>
    >;
    onConnect?: (c: { source: string; target: string }) => void;
    onEdgesDelete?: (e: { id: string }[]) => void;
    fitViewOptions?: unknown;
    children?: ReactNode;
  }) => {
    const { nodes, edges, nodeTypes, edgeTypes, onConnect, onEdgesDelete } = props;
    flow.lastFlowProps = props;
    flow.onConnect = onConnect;
    flow.onEdgesDelete = onEdgesDelete;
    flow.edges = edges;
    return (
      <div data-testid="mock-flow">
        {nodes.map((n) => {
          const Comp = nodeTypes[n.type];
          return (
            <div key={n.id} data-testid={`mock-node-${n.id}`}>
              <Comp id={n.id} data={n.data} selected={false} />
            </div>
          );
        })}
        {edges.map((e) => {
          const Comp = edgeTypes[e.type];
          return (
            <div key={e.id} data-testid={`mock-edge-${e.id}`} data-source={e.source} data-target={e.target}>
              <Comp id={e.id} data={e.data} markerEnd={e.markerEnd} sourceX={0} sourceY={0} targetX={100} targetY={100} />
            </div>
          );
        })}
        {props.children}
      </div>
    );
  },
  Controls: (props: { fitViewOptions?: unknown }) => {
    flow.lastControlsProps = props;
    return null;
  },
  Background: flow.background,
  MarkerType: { ArrowClosed: "arrowclosed" },
  BaseEdge: ({ id, path, style, markerEnd }: { id?: string; path: string; style?: CSSProperties; markerEnd?: unknown }) => (
    <path
      data-testid="mock-base-edge"
      id={id}
      d={path}
      stroke={style?.stroke as string | undefined}
      strokeDasharray={style?.strokeDasharray as string | undefined}
      markerEnd={markerEnd ? "url(#marker)" : undefined}
    />
  ),
  Handle: ({ type, id }: { type: string; id?: string }) => <div data-testid={id ? `handle-${id}` : `handle-${type}`} />,
  Position: { Top: "top", Bottom: "bottom", Left: "left", Right: "right" },
}));

import RoadmapCandidateGraph from "@/components/runs/RoadmapCandidateGraph";

function makeDoc(): RoadmapCandidatesDocument {
  return {
    milestones: [],
    epics: [
      {
        title: "Epic A",
        description: "",
        motivation: "",
        repos: null,
        priority: null,
        key: "epA",
        stories: [{ title: "Story A1", description: "", key: "stA1", tasks: [] }],
      },
      { title: "Epic B", description: "", motivation: "", repos: null, priority: null, key: "epB", stories: [] },
    ],
    dependencies: [{ blocking: "stA1", blocked: "epB" }],
  };
}

async function waitForElkReady() {
  await waitFor(() =>
    expect(screen.getByTestId("roadmap-candidate-graph")).toHaveAttribute("data-elk-ready", "true"),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  flow.onConnect = undefined;
  flow.onEdgesDelete = undefined;
  flow.edges = [];
  flow.lastFlowProps = undefined;
  flow.lastControlsProps = undefined;
  flow.background.mockReset();
  flow.background.mockImplementation(() => null);
  // Real hexes so resolveStatusColors() (dagLayout.ts) resolves something
  // meaningful instead of "" — see dagLayout.test.ts for the same pattern.
  const root = document.documentElement;
  root.classList.remove("dark");
  root.style.setProperty("--status-warning", "#ea9d34");
  root.style.setProperty("--status-info", "#286983");
});

describe("RoadmapCandidateGraph", () => {
  it("renders a node per candidate Epic/Story and the proposed dependency edge", async () => {
    renderWithProviders(<RoadmapCandidateGraph value={makeDoc()} onChange={vi.fn()} />);
    await waitForElkReady();

    expect(screen.getByText("Epic A")).toBeInTheDocument();
    expect(screen.getByText("Story A1")).toBeInTheDocument();
    expect(screen.getByText("Epic B")).toBeInTheDocument();
    expect(screen.getByTestId("mock-edge-dep:0")).toBeInTheDocument();
  });

  it("leads an anchored node's label with its Existing caption, and names a missing anchor", async () => {
    const doc = makeDoc();
    doc.epics[0] = { ...doc.epics[0], title: "Add dark mode to the settings page", existingId: "epic-1" };
    doc.epics[0].stories[0] = { ...doc.epics[0].stories[0], title: "", existingId: "story-1" };
    renderWithProviders(<RoadmapCandidateGraph value={doc} onChange={vi.fn()} />);
    await waitForElkReady();

    expect(screen.getByText("Existing · Add dark mode to the settings page")).toBeInTheDocument();
    expect(screen.getByText("Existing · Not found in this project")).toBeInTheDocument();
    expect(screen.getByText("Epic B")).toBeInTheDocument();
  });

  it("adds a dependency when two nodes are connected on the canvas", async () => {
    const onChange = vi.fn();
    const doc = makeDoc();
    renderWithProviders(<RoadmapCandidateGraph value={doc} onChange={onChange} />);
    await waitForElkReady();

    const model = candidateDocToGraph(doc);
    const epA = model.nodes.find((n) => n.key === "epA")!.id;
    const stA1 = model.nodes.find((n) => n.key === "stA1")!.id;
    act(() => flow.onConnect!({ source: epA, target: stA1 }));

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        dependencies: expect.arrayContaining([
          { blocking: "stA1", blocked: "epB" },
          { blocking: "epA", blocked: "stA1" },
        ]),
      }),
    );
  });

  it("does not add a dependency that would create a cycle", async () => {
    const onChange = vi.fn();
    const doc = makeDoc(); // stA1 → epB already exists
    renderWithProviders(<RoadmapCandidateGraph value={doc} onChange={onChange} />);
    await waitForElkReady();

    const model = candidateDocToGraph(doc);
    const epB = model.nodes.find((n) => n.key === "epB")!.id;
    const stA1 = model.nodes.find((n) => n.key === "stA1")!.id;
    act(() => flow.onConnect!({ source: epB, target: stA1 })); // would close stA1→epB→stA1

    expect(onChange).not.toHaveBeenCalled();
  });

  it("removes a dependency when its edge is deleted on the canvas", async () => {
    const onChange = vi.fn();
    const doc = makeDoc();
    renderWithProviders(<RoadmapCandidateGraph value={doc} onChange={onChange} />);
    await waitForElkReady();

    act(() => flow.onEdgesDelete!([{ id: "dep:0" }]));

    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ dependencies: [] }));
  });

  it("resolves its dependency edge's arrowhead marker color from the shared roadmap edge-style registry, not a hardcoded literal", async () => {
    renderWithProviders(<RoadmapCandidateGraph value={makeDoc()} onChange={vi.fn()} />);
    await waitForElkReady();

    const depEdge = flow.edges.find((e) => e.id === "dep:0");
    const markerColor = (depEdge?.markerEnd as { color?: string } | undefined)?.color;
    expect(markerColor).toBeTruthy();
    // Same value RoadmapGraph.tsx's own marker construction resolves for the
    // same "dependency" kind — proving this second, independent call site
    // (RoadmapCandidateGraph's own `dependencyColor`) shares the registry
    // instead of carrying its own `resolveStatusColors()["--status-warning"]`
    // copy that could silently diverge from it.
    const expected = getComputedStyle(document.documentElement)
      .getPropertyValue(ROADMAP_EDGE_STYLES.dependency.token)
      .trim();
    expect(markerColor).toBe(expected);
    // And distinct from a *different* kind's token, so this isn't a
    // coincidental match against the wrong entry.
    const otherToken = getComputedStyle(document.documentElement)
      .getPropertyValue(ROADMAP_EDGE_STYLES.epicDependency.token)
      .trim();
    expect(markerColor).not.toBe(otherToken);
  });

  it("fit never zooms a few proposed items past 100%", async () => {
    renderWithProviders(<RoadmapCandidateGraph value={makeDoc()} onChange={vi.fn()} />);
    await waitForElkReady();
    expect(flow.lastFlowProps?.fitViewOptions).toEqual({ padding: 0.2, maxZoom: 1 });
  });

  it("the zoom controls' fit stops at 100% too", async () => {
    renderWithProviders(<RoadmapCandidateGraph value={makeDoc()} onChange={vi.fn()} />);
    await waitForElkReady();
    expect(flow.lastControlsProps?.fitViewOptions).toEqual({ padding: 0.2, maxZoom: 1 });
  });

  it("the canvas draws no dot grid", async () => {
    renderWithProviders(<RoadmapCandidateGraph value={makeDoc()} onChange={vi.fn()} />);
    await waitForElkReady();
    expect(screen.getByTestId("mock-flow")).toBeInTheDocument();
    expect(flow.background).not.toHaveBeenCalled();
  });
});
