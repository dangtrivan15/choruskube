import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType, ReactNode } from "react";
import { renderWithProviders } from "@/__tests__/test-utils";
import type {
  EdgeKind,
  GraphSnapshot,
  NodeExecutionResponse,
  RunResponse,
  SnapshotEdge,
  SnapshotNode,
} from "@/lib/types";

// Mock @xyflow/react — real ReactFlow attaches d3-zoom/d3-drag pointer handlers to the pane
// that crash happy-dom on pointerdown (no window on some internal node during nodrag's
// mousedowned handler); see RoadmapGraph.test.tsx's identical rationale, which this mock
// mirrors for RunDag's structurally-similar ELK-driven canvas.
//
// The edge wrapper below reproduces two facts read directly out of the installed
// @xyflow/react source (node_modules/@xyflow/react/dist/esm/index.js), rather than assumed:
//   - the rendered <g> wrapper's className is `cc(['react-flow__edge', ..., edge.className, ...])`
//     — i.e. a caller-supplied `edge.className` DOES reach the DOM, unmangled.
//   - that same wrapper carries `data-id: id` and `data-testid: rf__edge-${id}`.
// Nodes are delegated to the real (unmocked) node components, same as RoadmapGraph.test.tsx,
// so DagNode's own rendering — label formatting, status text, routing-hub styling — executes
// for real. Edges render as plain attribute-carrying wrappers rather than delegating to
// `edgeTypes` — this test only asserts on the edge list React Flow receives (id/type/class),
// never DagEdge's own path-rendering internals, so DagEdge is never invoked here.
vi.mock("@xyflow/react", () => {
  return {
    ReactFlow: ({
      nodes,
      edges,
      nodeTypes,
      onNodeClick,
      onPaneClick,
      children,
    }: {
      nodes: {
        id: string;
        type: string;
        data: unknown;
        position: { x: number; y: number };
        selected?: boolean;
        selectable?: boolean;
      }[];
      edges: {
        id: string;
        type?: string;
        source: string;
        target: string;
        label?: ReactNode;
        className?: string;
        sourceHandle?: string;
        targetHandle?: string;
        data?: { kind?: string | null; state?: string | null; isActive?: boolean; isFlowing?: boolean; quiet?: boolean };
      }[];
      nodeTypes: Record<string, ComponentType<{ id: string; data: unknown; selected: boolean }>>;
      onNodeClick?: (event: unknown, node: { id: string }) => void;
      onPaneClick?: () => void;
      children?: ReactNode;
    }) => (
      <div data-testid="mock-react-flow-pane" onClick={() => onPaneClick?.()}>
        {nodes.map((n) => {
          const Comp = nodeTypes[n.type];
          return (
            <div
              key={n.id}
              data-testid={`mock-node-${n.id}`}
              data-x={n.position.x}
              data-y={n.position.y}
              data-selectable={n.selectable === false ? "false" : "true"}
              onClick={(e) => {
                e.stopPropagation();
                onNodeClick?.(e, n);
              }}
            >
              <Comp id={n.id} data={n.data} selected={n.selected ?? false} />
            </div>
          );
        })}
        {edges.map((e) => (
          <g
            key={e.id}
            data-testid={`rf__edge-${e.id}`}
            data-id={e.id}
            data-source={e.source}
            data-target={e.target}
            data-type={e.type ?? "default"}
            data-label={typeof e.label === "string" ? e.label : undefined}
            data-source-handle={e.sourceHandle}
            data-target-handle={e.targetHandle}
            data-kind={e.data?.kind ?? undefined}
            data-state={e.data?.state ?? undefined}
            data-active={String(e.data?.isActive ?? false)}
            data-flowing={String(e.data?.isFlowing ?? false)}
            data-quiet={String(e.data?.quiet ?? false)}
            className={["react-flow__edge", e.className].filter(Boolean).join(" ")}
          />
        ))}
        {children}
      </div>
    ),
    Controls: () => null,
    MarkerType: { ArrowClosed: "arrowclosed" },
    Handle: ({ type, id }: { type: string; id?: string }) => (
      <div data-testid={id ? `handle-${id}` : `handle-${type}`} />
    ),
    Position: { Top: "top", Bottom: "bottom", Left: "left", Right: "right" },
  };
});

// The controller reads React Flow's store, which the mock above doesn't provide, and has its own
// unit test. This stub only reports an apply for every key it is given, so RunDag's tests can
// check how it turns that into `data-viewport-ready`.
vi.mock("../DagViewportController", async () => {
  const { useEffect } = await import("react");
  function StubViewportController({
    resetKey,
    onApplied,
  }: {
    resetKey: string;
    onApplied: (key: string) => void;
  }) {
    // Once per key, like the real controller — not again whenever `onApplied` changes identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => onApplied(resetKey), [resetKey]);
    return null;
  }
  return { default: StubViewportController };
});

// Wraps @/lib/elkLayout's real `computeElkLayout` so tests can inspect exactly which snapshot
// each call received (requirement: all three layout consumers — computeElkLayout,
// buildFallbackLayout, and buildTopologyKey — must see a Supervisor-free snapshot) while still
// running the genuine elkjs layout underneath, same as RoadmapGraph.test.tsx does for its own
// (unmocked) ELK-backed layout.
const computeElkLayoutCalls: GraphSnapshot[] = [];
vi.mock("@/lib/elkLayout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/elkLayout")>();
  return {
    ...actual,
    computeElkLayout: vi.fn((snapshot: GraphSnapshot) => {
      computeElkLayoutCalls.push(snapshot);
      return actual.computeElkLayout(snapshot);
    }),
  };
});

import RunDag from "../RunDag";
import { computeElkLayout, elkEdgeId } from "@/lib/elkLayout";

const START_ID = "start";
const CODE_REVIEW_ID = "code_review";
const FINAL_APPROVAL_ID = "final_approval";
const SUPERVISOR_ID = "supervisor";

function snapshotWithSupervisor(): GraphSnapshot {
  return {
    nodes: [
      { template_node_id: START_ID, label: "start", executor_type: "ai", is_entrypoint: true },
      { template_node_id: CODE_REVIEW_ID, label: "code_review", executor_type: "ai", is_entrypoint: false },
      {
        template_node_id: FINAL_APPROVAL_ID,
        label: "final_approval",
        executor_type: "human",
        is_entrypoint: false,
      },
      {
        template_node_id: SUPERVISOR_ID,
        label: "supervisor",
        executor_type: "human",
        is_entrypoint: false,
        config_overrides: { routing_hub: true },
      },
    ],
    edges: [
      { template_edge_id: "e1", source_node_id: START_ID, target_node_id: CODE_REVIEW_ID, condition: null },
      {
        template_edge_id: "e2",
        source_node_id: CODE_REVIEW_ID,
        target_node_id: FINAL_APPROVAL_ID,
        condition: "approved",
      },
    ],
  };
}

function snapshotWithoutSupervisor(): GraphSnapshot {
  return {
    nodes: [
      { template_node_id: START_ID, label: "start", executor_type: "ai", is_entrypoint: true },
      { template_node_id: CODE_REVIEW_ID, label: "code_review", executor_type: "ai", is_entrypoint: false },
    ],
    edges: [
      { template_edge_id: "e1", source_node_id: START_ID, target_node_id: CODE_REVIEW_ID, condition: null },
    ],
  };
}

function makeExecution(
  overrides: Partial<NodeExecutionResponse> & { templateNodeId: string },
): NodeExecutionResponse {
  return {
    id: `exec-${overrides.templateNodeId}`,
    status: "pending",
    result: null,
    decision: null,
    podName: null,
    iteration: 1,
    startedAt: null,
    completedAt: null,
    errorMessage: null,
    graphVersion: 1,
    artifactRefs: "{}",
    label: null,
    loopGroup: null,
    reviewerType: null,
    traversedEdgeIds: null,
    requiredArtifacts: null,
    candidateBreakdown: null,
    ...overrides,
  };
}

function makeRun(overrides: Partial<RunResponse> = {}): RunResponse {
  return {
    id: "run-1",
    graphTemplateId: "tpl-1",
    templateName: "Feature Dev",
    name: null,
    status: "running",
    externalRunId: "ext-1",
    graphVersion: 1,
    graphSnapshot: snapshotWithSupervisor(),
    startedAt: null,
    completedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    nodeExecutions: [],
    pullRequests: [],
    promptText: null,
    task: null,
    autopilotId: null,
    storySpecVersion: null,
    artifactsExpiredAt: null,
    softwareProject: null,
    ...overrides,
  };
}

function renderDag(
  snapshot: GraphSnapshot,
  options: {
    nodeExecutions?: Array<Partial<NodeExecutionResponse> & { templateNodeId: string }>;
    selectedNodeId?: string | null;
  } = {},
) {
  const nodeExecutions = (options.nodeExecutions ?? []).map(makeExecution);
  const run = makeRun({ graphSnapshot: snapshot, nodeExecutions });
  return renderWithProviders(
    <RunDag run={run} onNodeSelect={vi.fn()} selectedNodeId={options.selectedNodeId} />,
  );
}

async function waitForGraphReady() {
  await waitFor(() =>
    expect(screen.getByTestId("run-dag-container")).toHaveAttribute("data-elk-ready", "true"),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  computeElkLayoutCalls.length = 0;
});

const snapNode = (id: string, overrides?: Record<string, unknown>): SnapshotNode => ({
  template_node_id: id,
  label: id,
  executor_type: "ai",
  is_entrypoint: id === "plan",
  ...(overrides ? { config_overrides: overrides } : {}),
});
const snapEdge = (
  templateEdgeId: string,
  source: string,
  target: string,
  condition: string | null,
  kind: EdgeKind,
): SnapshotEdge => ({
  template_edge_id: templateEdgeId,
  source_node_id: source,
  target_node_id: target,
  condition,
  kind,
});

function storyRunSnapshot(): GraphSnapshot {
  return {
    nodes: [
      ...["plan", "approve_plan", "build", "review", "test"].map((id) => snapNode(id)),
      snapNode("end", { end: true }),
      snapNode("supervisor", { routing_hub: true }),
    ],
    edges: [
      snapEdge("fwd-ready", "plan", "approve_plan", "ready", "forward"),
      snapEdge("fwd-approved", "approve_plan", "build", "approved", "forward"),
      snapEdge("fwd-built", "build", "review", "built", "forward"),
      snapEdge("fwd-reviewed", "review", "test", "approved", "forward"),
      snapEdge("sb-test-build", "test", "build", "failed", "send_back"),
      snapEdge("end-test", "test", "end", "passed", "end"),
      snapEdge("esc-review", "review", "supervisor", "escalate", "escalate"),
      snapEdge("route-build", "supervisor", "build", "route:build", "re_route"),
      snapEdge("route-test", "supervisor", "test", "route:test", "re_route"),
    ],
  };
}

function runOf(snapshot: GraphSnapshot, overrides: Partial<RunResponse> = {}): RunResponse {
  return makeRun({ graphSnapshot: snapshot, ...overrides });
}

function exec(templateNodeId: string, overrides: Partial<NodeExecutionResponse> = {}) {
  return makeExecution({ templateNodeId, status: "completed", ...overrides });
}

function dag(
  run: RunResponse,
  props: { selectedNodeId?: string | null; onNodeSelect?: () => void; enterMotion?: boolean } = {},
) {
  return (
    <RunDag
      run={run}
      onNodeSelect={props.onNodeSelect ?? vi.fn()}
      selectedNodeId={props.selectedNodeId}
      enterMotion={props.enterMotion}
    />
  );
}

describe("RunDag — Supervisor and End rendering", () => {
  it("feeds computeElkLayout the full snapshot, Supervisor and End included", async () => {
    renderWithProviders(dag(runOf(storyRunSnapshot())));
    await waitForGraphReady();
    const labels = computeElkLayoutCalls[computeElkLayoutCalls.length - 1].nodes.map((n) => n.label);
    expect(labels).toEqual(expect.arrayContaining(["supervisor", "end"]));
  });

  it("shows a hub edge once it fires, arrives, or touches the selected node", async () => {
    const run = runOf(storyRunSnapshot());
    const id = (s: string, t: string, c: string) => `rf__edge-${elkEdgeId(s, t, c)}`;
    const { rerender } = renderWithProviders(dag(run));
    await waitForGraphReady();
    expect(screen.queryByTestId(id("review", "supervisor", "escalate"))).toBeNull();

    // Fired in iteration 1, approved in iteration 2: the escalation still shows, re-routes stay hidden.
    const fired = {
      ...run,
      nodeExecutions: [
        exec("review", { iteration: 1, decision: "escalate", traversedEdgeIds: ["esc-review"] }),
        exec("review", { iteration: 2, decision: "approved", traversedEdgeIds: ["fwd-reviewed"] }),
      ],
    };
    rerender(dag(fired));
    expect(await screen.findByTestId(id("review", "supervisor", "escalate"))).toBeInTheDocument();
    expect(screen.queryByTestId(id("supervisor", "build", "route:build"))).toBeNull();
    expect(screen.queryByTestId(id("supervisor", "test", "route:test"))).toBeNull();

    rerender(dag(run, { selectedNodeId: "build" }));
    expect(await screen.findByTestId(id("supervisor", "build", "route:build"))).toBeInTheDocument();

    rerender(dag({ ...run, edgeStates: [{ templateEdgeId: "route-test", state: "arrived" }] }));
    expect(await screen.findByTestId(id("supervisor", "test", "route:test"))).toBeInTheDocument();
  });

  it("puts a send-back on the left handles with its kind and state", async () => {
    renderWithProviders(
      dag(runOf(storyRunSnapshot(), { edgeStates: [{ templateEdgeId: "sb-test-build", state: "wont_come" }] })),
    );
    const g = await screen.findByTestId(`rf__edge-${elkEdgeId("test", "build", "failed")}`);
    expect([g.dataset.sourceHandle, g.dataset.targetHandle, g.dataset.kind, g.dataset.state]).toEqual([
      "source-left",
      "target-left",
      "send_back",
      "wont_come",
    ]);
  });

  describe("a send-back's label", () => {
    const sendBack = () => `rf__edge-${elkEdgeId("test", "build", "failed")}`;

    it("is left off while the run has not taken it", async () => {
      renderWithProviders(dag(runOf(storyRunSnapshot(), { edgeStates: [{ templateEdgeId: "sb-test-build", state: "not_yet" }] })));
      expect(await screen.findByTestId(sendBack())).toHaveAttribute("data-quiet", "true");
    });

    it("is not left off for a forward edge", async () => {
      renderWithProviders(dag(runOf(storyRunSnapshot())));
      expect(await screen.findByTestId(`rf__edge-${elkEdgeId("plan", "approve_plan", "ready")}`)).toHaveAttribute("data-quiet", "false");
    });

    it.each([
      ["fired", { nodeExecutions: [exec("test", { decision: "failed", traversedEdgeIds: ["sb-test-build"] })] }],
      ["arrived", { edgeStates: [{ templateEdgeId: "sb-test-build", state: "arrived" as const }] }],
    ])("is shown once the run has taken it (%s)", async (_name, overrides) => {
      renderWithProviders(dag(runOf(storyRunSnapshot(), overrides)));
      expect(await screen.findByTestId(sendBack())).toHaveAttribute("data-quiet", "false");
    });

    it.each(["test", "build"])("is shown while its endpoint %s is selected", async (nodeId) => {
      renderWithProviders(dag(runOf(storyRunSnapshot()), { selectedNodeId: nodeId }));
      expect(await screen.findByTestId(sendBack())).toHaveAttribute("data-quiet", "false");
    });

    it("is left off again for an unrelated selected node", async () => {
      renderWithProviders(dag(runOf(storyRunSnapshot()), { selectedNodeId: "plan" }));
      expect(await screen.findByTestId(sendBack())).toHaveAttribute("data-quiet", "true");
    });
  });

  it("shows the run's outcome on End and makes it unselectable", async () => {
    renderWithProviders(dag(runOf(storyRunSnapshot(), { status: "blocked" })));
    const end = await screen.findByTestId("mock-node-end");
    expect(end).toHaveTextContent(/blocked/i);
    expect(end).toHaveAttribute("data-selectable", "false");
    expect(end.querySelector('[data-testid="dag-node"]')).toHaveAttribute("data-selected", "false");
  });

  it("ignores a click on End but selects any other node", async () => {
    const onNodeSelect = vi.fn();
    renderWithProviders(dag(runOf(storyRunSnapshot()), { onNodeSelect }));
    await waitForGraphReady();
    await userEvent.click(screen.getByTestId("mock-node-end"));
    expect(onNodeSelect).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId("mock-node-build"));
    expect(onNodeSelect).toHaveBeenCalledWith("build");
  });

  it("draws no glyph when edgeStates is absent", async () => {
    renderWithProviders(dag(runOf(storyRunSnapshot(), { edgeStates: undefined })));
    expect(
      await screen.findByTestId(`rf__edge-${elkEdgeId("plan", "approve_plan", "ready")}`),
    ).not.toHaveAttribute("data-state");
  });

  it("renders a kind-less snapshot with no hub edges", async () => {
    renderWithProviders(
      dag(
        runOf(snapshotWithSupervisor(), {
          nodeExecutions: [exec(CODE_REVIEW_ID, { decision: "escalate" })],
        }),
      ),
    );
    await waitForGraphReady();
    expect(document.querySelectorAll('[data-testid^="rf__edge-supervisor"]')).toHaveLength(0);
    const edge = screen.getByTestId(`rf__edge-${elkEdgeId(START_ID, CODE_REVIEW_ID, null)}`);
    expect(edge.dataset.sourceHandle).toBe("source-bottom");
    expect(edge.dataset.targetHandle).toBe("target-top");
    expect(edge).toHaveClass("dag-edge--undeclared");
    expect(
      screen.getByTestId(`mock-node-${SUPERVISOR_ID}`).querySelector('[data-testid="dag-node"]'),
    ).toHaveAttribute("data-routing-hub", "true");
  });

  it("still renders the Supervisor when ELK fails", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(computeElkLayout).mockRejectedValueOnce(new Error("boom"));
    renderWithProviders(dag(runOf(storyRunSnapshot())));
    expect(await screen.findByTestId("mock-node-supervisor")).toBeInTheDocument();
    expect(screen.getByTestId("run-dag-container")).toHaveAttribute("data-elk-fallback", "true");
    consoleError.mockRestore();
  });
});

describe("RunDag — motion", () => {
  const edgeId = `rf__edge-${elkEdgeId(START_ID, CODE_REVIEW_ID, null)}`;
  const flowing = async (targetStatus: string) => {
    const run = runOf(snapshotWithoutSupervisor(), {
      nodeExecutions: [
        exec(START_ID, { traversedEdgeIds: ["e1"] }),
        makeExecution({ templateNodeId: CODE_REVIEW_ID, status: targetStatus }),
      ],
    });
    renderWithProviders(dag(run));
    await waitForGraphReady();
    return screen.getByTestId(edgeId);
  };

  it.each(["running", "finalizing"])("a fired edge into a %s node flows", async (status) => {
    const edge = await flowing(status);
    expect(edge).toHaveAttribute("data-active", "true");
    expect(edge).toHaveAttribute("data-flowing", "true");
  });

  it("an awaiting_human target is active, not flowing", async () => {
    const edge = await flowing("awaiting_human");
    expect(edge).toHaveAttribute("data-active", "true");
    expect(edge).toHaveAttribute("data-flowing", "false");
  });

  it("an edge that did not fire into a running node does not flow", async () => {
    const run = runOf(snapshotWithoutSupervisor(), {
      nodeExecutions: [exec(START_ID), makeExecution({ templateNodeId: CODE_REVIEW_ID, status: "running" })],
    });
    renderWithProviders(dag(run));
    await waitForGraphReady();
    expect(screen.getByTestId(edgeId)).toHaveAttribute("data-flowing", "false");
  });

  it("enterMotion numbers nodes from 2", async () => {
    renderWithProviders(dag(runOf(snapshotWithoutSupervisor()), { enterMotion: true }));
    await waitForGraphReady();
    const nodes = screen.getAllByTestId("dag-node");
    expect(nodes.map((n) => n.style.getPropertyValue("--enter-i"))).toEqual(["2", "3"]);
  });

  it("no enterMotion leaves nodes still", async () => {
    renderWithProviders(dag(runOf(snapshotWithoutSupervisor())));
    await waitForGraphReady();
    for (const n of screen.getAllByTestId("dag-node")) expect(n.className).not.toContain("motion-enter");
  });
});

describe("RunDag — selection", () => {
  it("marks the selected node data-selected=\"true\" and leaves others false", async () => {
    renderDag(snapshotWithoutSupervisor(), { selectedNodeId: CODE_REVIEW_ID });
    await waitForGraphReady();

    const selected = screen.getByTestId(`mock-node-${CODE_REVIEW_ID}`).querySelector('[data-testid="dag-node"]');
    const other = screen.getByTestId(`mock-node-${START_ID}`).querySelector('[data-testid="dag-node"]');
    expect(selected).toHaveAttribute("data-selected", "true");
    expect(other).toHaveAttribute("data-selected", "false");
  });

  it("omitting selectedNodeId/focusNodeId/compact/viewportKey keeps current behaviour", async () => {
    const { container } = renderDag(snapshotWithoutSupervisor());
    await waitForGraphReady();

    expect(screen.getAllByTestId(/^mock-node-/)).toHaveLength(2);
    for (const node of container.querySelectorAll('[data-testid="dag-node"]')) {
      expect(node).toHaveAttribute("data-selected", "false");
    }
  });
});

describe("RunDag — viewport readiness", () => {
  it("stays ready when another run of the same template is shown and the controller applies for it", async () => {
    const snapshot = snapshotWithoutSupervisor();
    const { rerender } = renderWithProviders(
      <RunDag run={makeRun({ id: "run-1", graphSnapshot: snapshot })} onNodeSelect={vi.fn()} viewportKey="run-1" />,
    );
    await waitForGraphReady();
    const container = screen.getByTestId("run-dag-container");
    expect(container).toHaveAttribute("data-viewport-ready", "true");

    // Same topology, so the controller applies in the same commit that changes the key; a
    // readiness reset scheduled from RunDag's own effect would land after it and stick at false.
    rerender(
      <RunDag run={makeRun({ id: "run-2", graphSnapshot: snapshot })} onNodeSelect={vi.fn()} viewportKey="run-2" />,
    );
    await waitFor(() => expect(container).toHaveAttribute("data-viewport-ready", "true"));
  });
});
