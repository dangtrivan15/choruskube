import { describe, expect, it } from "vitest";
import {
  declaresKinds,
  edgePorts,
  edgeStateGlyph,
  edgeStateLabel,
  endNodeStatus,
  isEndNode,
  isFlowEdge,
  isHubEdge,
  isRoutingHub,
} from "@/lib/edgeKinds";
import type { EdgeKind, EdgeState, SnapshotEdge, SnapshotNode } from "@/lib/types";

const node = (o: Record<string, unknown>): SnapshotNode => ({
  template_node_id: "n",
  label: "n",
  executor_type: "ai",
  is_entrypoint: false,
  config_overrides: o,
});
const edge = (kind?: EdgeKind | null): SnapshotEdge => ({
  template_edge_id: "e",
  source_node_id: "a",
  target_node_id: "b",
  condition: null,
  kind,
});

describe("edgeKinds", () => {
  it("recognises the Supervisor and End by their markers", () => {
    expect(isRoutingHub(node({ routing_hub: true }))).toBe(true);
    expect(isEndNode(node({ end: true }))).toBe(true);
    expect(isEndNode(node({ end: "true" }))).toBe(false);
    expect(isRoutingHub({ ...node({}), config_overrides: undefined })).toBe(false);
  });

  it("treats a snapshot as declared only when every edge has a kind", () => {
    expect(declaresKinds({ nodes: [], edges: [edge("forward"), edge("end")] })).toBe(true);
    expect(declaresKinds({ nodes: [], edges: [edge("forward"), edge(null)] })).toBe(false);
    expect(declaresKinds({ nodes: [], edges: [edge(undefined)] })).toBe(false);
    expect(declaresKinds({ nodes: [], edges: [] })).toBe(true);
  });

  it("splits flow edges from hub and end edges", () => {
    expect([edge("forward"), edge("send_back"), edge(null), edge(undefined)].every(isFlowEdge)).toBe(true);
    expect([edge("escalate"), edge("re_route"), edge("end")].some(isFlowEdge)).toBe(false);
    expect([isHubEdge(edge("escalate")), isHubEdge(edge("re_route")), isHubEdge(edge("end"))]).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("maps states to glyphs and words, and End to the run outcome", () => {
    expect((["arrived", "wont_come", "not_yet"] as EdgeState[]).map(edgeStateGlyph)).toEqual(["✓", "✗", "·"]);
    expect(edgeStateLabel("wont_come")).toBe("won't come");
    expect(edgeStateLabel("arrived")).toBe("arrived");
    expect(edgeStateLabel("not_yet")).toBe("not yet");
    expect(["completed", "blocked", "failed", "running"].map(endNodeStatus)).toEqual([
      "completed",
      "blocked",
      "pending",
      "pending",
    ]);
  });
});

describe("edgePorts", () => {
  const e = (kind: EdgeKind, source: string, target: string): SnapshotEdge => ({
    template_edge_id: "e",
    source_node_id: source,
    target_node_id: target,
    condition: null,
    kind,
  });
  it("gives each kind its ports", () => {
    expect(edgePorts(e("send_back", "test", "build"), true)).toEqual({ sourceHandle: "source-left", targetHandle: "target-left", elkReversed: true });
    expect(edgePorts(e("send_back", "review", "review"), true)).toEqual({ sourceHandle: "source-bottom", targetHandle: "target-top", elkReversed: false });
    expect(edgePorts(e("escalate", "review", "sup"), true)).toMatchObject({ sourceHandle: "source-right", targetHandle: "target-left" });
    expect(edgePorts(e("re_route", "sup", "build"), true)).toMatchObject({ sourceHandle: "source-left", targetHandle: "target-right" });
    expect(edgePorts(e("send_back", "test", "build"), false)).toMatchObject({ sourceHandle: "source-bottom", elkReversed: false });
  });
});
