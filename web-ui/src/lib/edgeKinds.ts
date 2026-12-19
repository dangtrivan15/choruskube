import type { EdgeState, GraphSnapshot, SnapshotEdge, SnapshotNode } from "@/lib/types";

/** The Supervisor: the node escalate and re-route edges meet. Markers are JSON booleans. */
export function isRoutingHub(node: SnapshotNode): boolean {
  return node.config_overrides?.routing_hub === true;
}

export function isEndNode(node: SnapshotNode): boolean {
  return node.config_overrides?.end === true;
}

/** True only when every edge carries a kind; a mixed snapshot is laid out as undeclared. */
export function declaresKinds(snapshot: GraphSnapshot): boolean {
  return snapshot.edges.every((e) => e.kind != null);
}

export function isHubEdge(edge: SnapshotEdge): boolean {
  return edge.kind === "escalate" || edge.kind === "re_route";
}

/** Forward, send-back and undeclared edges: everything that is neither a hub edge nor an end edge. */
export function isFlowEdge(edge: SnapshotEdge): boolean {
  return !isHubEdge(edge) && edge.kind !== "end";
}

export function edgeStateGlyph(state: EdgeState): "✓" | "✗" | "·" {
  switch (state) {
    case "arrived":
      return "✓";
    case "wont_come":
      return "✗";
    case "not_yet":
      return "·";
  }
}

export function edgeStateLabel(state: EdgeState): "arrived" | "won't come" | "not yet" {
  switch (state) {
    case "arrived":
      return "arrived";
    case "wont_come":
      return "won't come";
    case "not_yet":
      return "not yet";
  }
}

/** End has no execution; it shows the run's outcome once the run is completed or blocked. */
export function endNodeStatus(runStatus: string): string {
  return runStatus === "completed" || runStatus === "blocked" ? runStatus : "pending";
}
