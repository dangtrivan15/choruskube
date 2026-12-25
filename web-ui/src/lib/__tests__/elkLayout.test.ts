import { describe, it, expect } from "vitest";
import {
  computeElkLayout,
  elkEdgeId,
  routeHubEdge,
  ELK_NODE_WIDTH,
  ELK_NODE_HEIGHT,
  type ElkLayoutResult,
  computeRoadmapTreeLayout,
  buildRoadmapTopologyKey,
  roadmapHierarchyEdgeId,
  roadmapDependencyEdgeId,
  roadmapExternalNodeId,
  roadmapCrossEpicEdgeId,
  ROADMAP_NODE_WIDTH,
  ROADMAP_NODE_HEIGHT,
  type RoadmapTreeInput,
} from "../elkLayout";
import { isHubEdge } from "../edgeKinds";
import type { EdgeKind, GraphSnapshot, SnapshotEdge, SnapshotNode } from "../types";

const linearSnapshot: GraphSnapshot = {
  nodes: [
    { template_node_id: "a", label: "A", executor_type: "ai", is_entrypoint: true  },
    { template_node_id: "b", label: "B", executor_type: "ai", is_entrypoint: false },
  ],
  edges: [{ template_edge_id: "e-ab", source_node_id: "a", target_node_id: "b", condition: null }],
};

describe("computeElkLayout — basic", () => {
  it("returns top-left positions for every node", async () => {
    const result = await computeElkLayout(linearSnapshot);
    expect(result.nodes.size).toBe(2);
    expect(result.nodes.get("a")).toMatchObject({ x: expect.any(Number), y: expect.any(Number) });
    expect(result.nodes.get("b")).toMatchObject({ x: expect.any(Number), y: expect.any(Number) });
  });

  it("returns a route with at least source and target points for every edge", async () => {
    const result = await computeElkLayout(linearSnapshot);
    const route = result.edges.get(elkEdgeId("a", "b", null));
    expect(route).toBeDefined();
    expect(route!.points.length).toBeGreaterThanOrEqual(2);
  });
});

const fanoutSnapshot: GraphSnapshot = {
  nodes: [
    { template_node_id: "root", label: "Root", executor_type: "ai", is_entrypoint: true  },
    { template_node_id: "c1",   label: "C1",   executor_type: "ai", is_entrypoint: false },
    { template_node_id: "c2",   label: "C2",   executor_type: "ai", is_entrypoint: false },
  ],
  edges: [
    { template_edge_id: "e-rc1", source_node_id: "root", target_node_id: "c1", condition: "approved" },
    { template_edge_id: "e-rc2", source_node_id: "root", target_node_id: "c2", condition: "rejected" },
  ],
};

const cycleSnapshot: GraphSnapshot = {
  nodes: [
    { template_node_id: "a", label: "A", executor_type: "ai", is_entrypoint: true  },
    { template_node_id: "b", label: "B", executor_type: "ai", is_entrypoint: false },
    { template_node_id: "c", label: "C", executor_type: "ai", is_entrypoint: false },
  ],
  edges: [
    { template_edge_id: "e-ab", source_node_id: "a", target_node_id: "b", condition: null },
    { template_edge_id: "e-bc", source_node_id: "b", target_node_id: "c", condition: null },
    { template_edge_id: "e-ca", source_node_id: "c", target_node_id: "a", condition: "retry" },
  ],
};

const isolatedSnapshot: GraphSnapshot = {
  nodes: [
    { template_node_id: "lonely", label: "Lonely", executor_type: "ai", is_entrypoint: false },
  ],
  edges: [],
};

describe("computeElkLayout — topology coverage", () => {
  it("places every node in a fan-out", async () => {
    const result = await computeElkLayout(fanoutSnapshot);
    expect(result.nodes.size).toBe(3);
    expect(result.edges.size).toBe(2);
  });

  it("returns routes for back-edges without throwing", async () => {
    const result = await computeElkLayout(cycleSnapshot);
    expect(result.nodes.size).toBe(3);
    expect(result.edges.size).toBe(3);
    const back = result.edges.get(elkEdgeId("c", "a", "retry"));
    expect(back).toBeDefined();
    expect(back!.points.length).toBeGreaterThanOrEqual(2);
  });

  it("places isolated nodes", async () => {
    const result = await computeElkLayout(isolatedSnapshot);
    expect(result.nodes.size).toBe(1);
    expect(result.nodes.get("lonely")).toBeDefined();
  });
});

describe("computeElkLayout — labels", () => {
  it("returns a placed label rect for edges with a condition", async () => {
    const result = await computeElkLayout(fanoutSnapshot);
    const approved = result.edges.get(elkEdgeId("root", "c1", "approved"));
    expect(approved?.label).toBeDefined();
    expect(approved!.label!.width).toBeGreaterThan(0);
    expect(approved!.label!.height).toBeGreaterThan(0);
  });

  it("does not return a label for edges without a condition", async () => {
    const result = await computeElkLayout(cycleSnapshot);
    const ab = result.edges.get(elkEdgeId("a", "b", null));
    expect(ab?.label).toBeUndefined();
  });
});

// --- Roadmap Graph View: tree layout ---------------------------------------

const roadmapFixture: RoadmapTreeInput = {
  nodes: [
    { id: "epic-1", parentId: null },
    { id: "story-1", parentId: "epic-1" },
    { id: "story-2", parentId: "epic-1" },
    { id: "task-1", parentId: "story-1" },
    { id: "task-2", parentId: "story-1" },
    { id: "task-3", parentId: "story-2" },
  ],
  dependencyEdges: [{ id: "dep-1", source: "task-1", target: "task-3" }],
};

describe("computeRoadmapTreeLayout", () => {
  it("places every node and routes every hierarchy edge for a fixture tree", async () => {
    const result = await computeRoadmapTreeLayout(roadmapFixture);

    expect(result.nodes.size).toBe(6);
    for (const node of roadmapFixture.nodes) {
      expect(result.nodes.get(node.id)).toMatchObject({ x: expect.any(Number), y: expect.any(Number) });
    }

    expect(result.edges.get(roadmapHierarchyEdgeId("epic-1", "story-1"))).toBeDefined();
    expect(result.edges.get(roadmapHierarchyEdgeId("epic-1", "story-2"))).toBeDefined();
    expect(result.edges.get(roadmapHierarchyEdgeId("story-1", "task-1"))).toBeDefined();
  });

  it("routes a blocking dependency edge distinctly from hierarchy edges", async () => {
    const result = await computeRoadmapTreeLayout(roadmapFixture);

    const dependencyRoute = result.edges.get(roadmapDependencyEdgeId("dep-1"));
    expect(dependencyRoute).toBeDefined();
    expect(dependencyRoute!.points.length).toBeGreaterThanOrEqual(2);
    // Distinct id namespace from hierarchy edges — never collides with `parent=>child`.
    expect(roadmapDependencyEdgeId("dep-1")).not.toBe(roadmapHierarchyEdgeId("task-1", "task-3"));
  });

  it("produces stable output across repeated calls for the same fixture", async () => {
    const first = await computeRoadmapTreeLayout(roadmapFixture);
    const second = await computeRoadmapTreeLayout(roadmapFixture);

    expect([...second.nodes.entries()]).toEqual([...first.nodes.entries()]);
    expect([...second.edges.keys()].sort()).toEqual([...first.edges.keys()].sort());
  });

  it("omits a dependency edge whose endpoint has been filtered out (collapsed away)", async () => {
    const withoutTask3: RoadmapTreeInput = {
      nodes: roadmapFixture.nodes.filter((n) => n.id !== "task-3"),
      dependencyEdges: roadmapFixture.dependencyEdges,
    };
    const result = await computeRoadmapTreeLayout(withoutTask3);
    expect(result.edges.get(roadmapDependencyEdgeId("dep-1"))).toBeUndefined();
  });

  it("a roadmap hierarchy edge leaves its parent's bottom centre at the roadmap node size", async () => {
    const result = await computeRoadmapTreeLayout(roadmapFixture);
    const epic = result.nodes.get("epic-1")!;
    const start = result.edges.get(roadmapHierarchyEdgeId("epic-1", "story-1"))!.points[0];
    expect(start.x).toBeCloseTo(epic.x + ROADMAP_NODE_WIDTH / 2, 1);
    expect(start.y).toBeCloseTo(epic.y + ROADMAP_NODE_HEIGHT, 1);
  });

  it("external nodes are laid out at the roadmap node size", async () => {
    const externalId = roadmapExternalNodeId("other-task");
    const edgeId = roadmapCrossEpicEdgeId("other-task::task-1");
    const result = await computeRoadmapTreeLayout({
      ...roadmapFixture,
      externalNodes: [{ id: externalId }],
      externalEdges: [{ id: edgeId, externalNodeId: externalId, internalItemId: "task-1" }],
    });
    const ext = result.nodes.get(externalId)!;
    const points = result.edges.get(edgeId)!.points;
    const end = points[points.length - 1];
    expect(end.x).toBeCloseTo(ext.x + ROADMAP_NODE_WIDTH / 2, 1);
    expect(end.y).toBeCloseTo(ext.y, 1);
  });
});

describe("buildRoadmapTopologyKey", () => {
  it("is stable for the same topology and collapsed set regardless of set iteration order", () => {
    const a = buildRoadmapTopologyKey(roadmapFixture, new Set(["story-1", "story-2"]));
    const b = buildRoadmapTopologyKey(roadmapFixture, new Set(["story-2", "story-1"]));
    expect(a).toBe(b);
  });

  it("does not change when only status-like data would change (topology + collapse set fixed)", () => {
    const a = buildRoadmapTopologyKey(roadmapFixture, new Set());
    const b = buildRoadmapTopologyKey(roadmapFixture, new Set());
    expect(a).toBe(b);
  });

  it("changes when the collapsed-node set changes, with topology held fixed", () => {
    const collapsed = buildRoadmapTopologyKey(roadmapFixture, new Set(["story-1"]));
    const expanded = buildRoadmapTopologyKey(roadmapFixture, new Set());
    expect(collapsed).not.toBe(expanded);
  });

  it("changes when the underlying topology changes, with collapse set held fixed", () => {
    const withExtraTask: RoadmapTreeInput = {
      nodes: [...roadmapFixture.nodes, { id: "task-4", parentId: "story-2" }],
      dependencyEdges: roadmapFixture.dependencyEdges,
    };
    const before = buildRoadmapTopologyKey(roadmapFixture, new Set());
    const after = buildRoadmapTopologyKey(withExtraTask, new Set());
    expect(before).not.toBe(after);
  });
});

const W = ELK_NODE_WIDTH;
const H = ELK_NODE_HEIGHT;

const snapNode = (id: string, overrides?: Record<string, unknown>): SnapshotNode => ({
  template_node_id: id,
  label: id,
  executor_type: "ai",
  is_entrypoint: id === "plan",
  ...(overrides ? { config_overrides: overrides } : {}),
});
const snapEdge = (
  source: string,
  target: string,
  condition: string | null,
  kind?: EdgeKind,
): SnapshotEdge => ({
  template_edge_id: `${source}-${target}-${condition ?? ""}`,
  source_node_id: source,
  target_node_id: target,
  condition,
  ...(kind ? { kind } : {}),
});

const workNodes = ["plan", "approve_plan", "build", "review", "test", "final_approval"];
const storyRun: GraphSnapshot = {
  nodes: [
    ...workNodes.map((id) => snapNode(id)),
    snapNode("end", { end: true }),
    snapNode("supervisor", { routing_hub: true }),
  ],
  edges: [
    snapEdge("plan", "approve_plan", "ready", "forward"),
    snapEdge("approve_plan", "build", "approved", "forward"),
    snapEdge("approve_plan", "plan", "redraft", "send_back"),
    snapEdge("approve_plan", "end", "blocked", "end"),
    snapEdge("build", "review", "built", "forward"),
    snapEdge("build", "plan", "replan", "send_back"),
    snapEdge("build", "end", "blocked", "end"),
    snapEdge("review", "test", "approved", "forward"),
    snapEdge("review", "review", "revised", "send_back"),
    snapEdge("review", "plan", "replan", "send_back"),
    snapEdge("test", "final_approval", "passed", "forward"),
    snapEdge("test", "build", "failed", "send_back"),
    snapEdge("final_approval", "end", "approved", "end"),
    snapEdge("final_approval", "review", "rereview", "send_back"),
    snapEdge("plan", "supervisor", "escalate", "escalate"),
    snapEdge("build", "supervisor", "escalate", "escalate"),
    snapEdge("review", "supervisor", "escalate", "escalate"),
    ...workNodes.map((id) => snapEdge("supervisor", id, `route:${id}`, "re_route")),
  ],
};

function fanout(kind: EdgeKind | undefined): GraphSnapshot {
  return {
    nodes: ["start", "branch_a", "branch_b", "branch_c", "merge"].map((id) => snapNode(id)),
    edges: [
      ...["branch_a", "branch_b", "branch_c"].map((b) => snapEdge("start", b, null, kind)),
      ...["branch_a", "branch_b", "branch_c"].map((b) => snapEdge(b, "merge", null, kind)),
    ],
  };
}

describe("computeElkLayout — edge kinds", () => {
  it("places the glyph slot of a condition-less edge on its own edge", async () => {
    const r = await computeElkLayout({
      nodes: ["a", "b", "c"].map((id) => snapNode(id)),
      edges: [snapEdge("a", "b", null, "forward"), snapEdge("b", "c", null, "forward")],
    });
    const [ab, bc] = [r.edges.get(elkEdgeId("a", "b", null))!, r.edges.get(elkEdgeId("b", "c", null))!];
    expect(ab.label!.y).toBeGreaterThanOrEqual(r.nodes.get("a")!.y + H);
    expect(ab.label!.y + ab.label!.height).toBeLessThanOrEqual(r.nodes.get("b")!.y);
    expect(bc.label!.y).toBeGreaterThanOrEqual(r.nodes.get("b")!.y + H);
  });

  it("lays the Story Run chain out as one column, forward edges down, labels reserving the glyph", async () => {
    const r = await computeElkLayout(storyRun);
    const chain = ["plan", "approve_plan", "build", "review", "test", "final_approval", "end"];
    expect(new Set(chain.map((id) => r.nodes.get(id)!.x)).size).toBe(1);
    for (const e of storyRun.edges.filter((e) => e.kind === "forward" || e.kind === "end"))
      expect(r.nodes.get(e.target_node_id)!.y).toBeGreaterThan(r.nodes.get(e.source_node_id)!.y);
    const ready = r.edges.get(elkEdgeId("plan", "approve_plan", "ready"))!;
    expect(ready.label!.width).toBe(Math.ceil(5 * 6.6) + 8 + 15);
  });

  it("routes a send-back between left sides and a self-loop over bottom and top", async () => {
    const r = await computeElkLayout(storyRun);
    const t = r.nodes.get("test")!;
    const b = r.nodes.get("build")!;
    const rv = r.nodes.get("review")!;
    const sb = r.edges.get(elkEdgeId("test", "build", "failed"))!.points;
    expect(sb[0]).toEqual({ x: t.x, y: t.y + H / 2 });
    expect(sb[sb.length - 1]).toEqual({ x: b.x, y: b.y + H / 2 });
    expect(r.edges.get(elkEdgeId("review", "review", "revised"))!.points[0].y).toBe(rv.y + H);
  });

  it("places the Supervisor right of every node, route and label ELK drew", async () => {
    const r = await computeElkLayout(storyRun);
    const drawn = storyRun.edges
      .filter((e) => !isHubEdge(e))
      .map((e) => r.edges.get(elkEdgeId(e.source_node_id, e.target_node_id, e.condition))!);
    const right = Math.max(
      ...[...r.nodes].filter(([id]) => id !== "supervisor").map(([, p]) => p.x + W),
      ...drawn.flatMap((d) => d.points.map((p) => p.x)),
      ...drawn.map((d) => d.label!.x + d.label!.width),
    );
    expect(r.nodes.get("supervisor")!.x).toBe(right + 64);
  });

  it("routes hub edges through the gaps between layers", async () => {
    const r = await computeElkLayout(storyRun);
    const hub = r.nodes.get("supervisor")!;
    const review = r.nodes.get("review")!;
    const build = r.nodes.get("build")!;
    const esc = r.edges.get(elkEdgeId("review", "supervisor", "escalate"))!;
    expect(esc).toEqual(routeHubEdge("escalate", review, hub));
    expect(esc.points[2]).toEqual({ x: review.x + W + 8, y: review.y - 8 });
    expect(esc.points[3].x).toBe(hub.x - 40);
    const back = r.edges.get(elkEdgeId("supervisor", "build", "route:build"))!;
    expect(back.points[1].x).toBe(hub.x - 20);
    expect(back.points[back.points.length - 1]).toEqual({ x: build.x + W, y: build.y + H / 2 });
    expect(back.label!.width).toBe(18);
  });

  it("draws straight bottom-to-top hub edges when only some edges declare a kind", async () => {
    const r = await computeElkLayout({
      nodes: [snapNode("a"), snapNode("b"), snapNode("supervisor", { routing_hub: true })],
      edges: [
        snapEdge("a", "b", "ok"),
        snapEdge("a", "supervisor", "escalate", "escalate"),
        snapEdge("supervisor", "b", "route:b", "re_route"),
      ],
    });
    const a = r.nodes.get("a")!;
    const b = r.nodes.get("b")!;
    const hub = r.nodes.get("supervisor")!;
    expect(r.edges.get(elkEdgeId("a", "supervisor", "escalate"))!.points).toEqual([
      { x: a.x + W / 2, y: a.y + H },
      { x: hub.x + W / 2, y: hub.y },
    ]);
    expect(r.edges.get(elkEdgeId("supervisor", "b", "route:b"))!.points).toEqual([
      { x: hub.x + W / 2, y: hub.y + H },
      { x: b.x + W / 2, y: b.y },
    ]);
  });

  it("keeps a fan-out's layers and x-order when kinds are declared", async () => {
    const order = (r: ElkLayoutResult) =>
      [...r.nodes].sort(([, a], [, b]) => a.y - b.y || a.x - b.x).map(([id]) => id);
    expect(order(await computeElkLayout(fanout("forward")))).toEqual(
      order(await computeElkLayout(fanout(undefined))),
    );
  });

  it("keeps today's ports for a kind-less snapshot", async () => {
    const r = await computeElkLayout(cycleSnapshot);
    expect(r.edges.get(elkEdgeId("c", "a", "retry"))!.points[0].y).toBe(r.nodes.get("c")!.y + H);
  });

  it("skips an edge whose endpoint is not a node instead of throwing", async () => {
    const ghost = { template_edge_id: "x", source_node_id: "ghost", target_node_id: "a", condition: null };
    const r = await computeElkLayout({ ...linearSnapshot, edges: [...linearSnapshot.edges, ghost] });
    expect(r.edges.has(elkEdgeId("ghost", "a", null))).toBe(false);
  });

  it("skips a hub edge whose far endpoint is missing instead of throwing", async () => {
    const r = await computeElkLayout({
      nodes: [snapNode("a"), snapNode("b"), snapNode("supervisor", { routing_hub: true })],
      edges: [
        snapEdge("a", "b", "ok", "forward"),
        snapEdge("a", "supervisor", "escalate", "escalate"),
        snapEdge("supervisor", "ghost", "route:ghost", "re_route"),
        snapEdge("a", "ghost_hub", "escalate", "escalate"),
      ],
    });
    expect(r.edges.has(elkEdgeId("supervisor", "ghost", "route:ghost"))).toBe(false);
    expect(r.edges.has(elkEdgeId("a", "ghost_hub", "escalate"))).toBe(false);
    expect(r.edges.has(elkEdgeId("a", "supervisor", "escalate"))).toBe(true);
  });

  it("places a snapshot of only hub nodes at a finite position", async () => {
    const r = await computeElkLayout({ nodes: [snapNode("supervisor", { routing_hub: true })], edges: [] });
    expect(r.nodes.get("supervisor")).toEqual({ x: 64, y: 0 });
  });

  it("lets forward edges, not a send-back declared first, decide the layers", async () => {
    const r = await computeElkLayout({
      nodes: [snapNode("c"), snapNode("b"), snapNode("a")],
      edges: [
        snapEdge("c", "a", "back", "send_back"),
        snapEdge("a", "b", "x", "forward"),
        snapEdge("b", "c", "y", "forward"),
      ],
    });
    expect(r.nodes.get("a")!.y).toBeLessThan(r.nodes.get("b")!.y);
    expect(r.nodes.get("b")!.y).toBeLessThan(r.nodes.get("c")!.y);
  });

  it("reverses each send-back once when two share a node pair", async () => {
    const r = await computeElkLayout({
      nodes: [snapNode("a"), snapNode("b")],
      edges: [
        snapEdge("a", "b", "go", "forward"),
        snapEdge("b", "a", "one", "send_back"),
        snapEdge("b", "a", "two", "send_back"),
      ],
    });
    for (const c of ["one", "two"]) {
      const pts = r.edges.get(elkEdgeId("b", "a", c))!.points;
      expect(pts[0].y).toBe(r.nodes.get("b")!.y + H / 2);
      expect(pts[pts.length - 1].y).toBe(r.nodes.get("a")!.y + H / 2);
    }
  });
});
