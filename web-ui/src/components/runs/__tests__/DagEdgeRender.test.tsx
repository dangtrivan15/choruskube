import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { EdgeProps } from "@xyflow/react";
import DagEdge from "../DagEdge";
import type { DagEdgeData, DagEdgeType } from "../DagEdge";

vi.mock("@xyflow/react", () => ({
  BaseEdge: () => <path data-testid="base-edge" />,
  EdgeLabelRenderer: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

function renderEdge(data: Partial<DagEdgeData>) {
  const props = {
    id: "e1",
    sourceX: 0,
    sourceY: 0,
    targetX: 100,
    targetY: 100,
    data: { condition: null, effectiveStatus: "pending", isActive: false, ...data },
  } as unknown as EdgeProps<DagEdgeType>;
  return render(
    <svg>
      <DagEdge {...props} />
    </svg>,
  );
}

describe("DagEdge rendering", () => {
  it("marks the edge with its kind, state and condition", () => {
    renderEdge({ kind: "send_back", state: "arrived", condition: "failed" });
    const g = screen.getByTestId("dag-edge");
    expect([g.dataset.edgeKind, g.dataset.edgeState, g.dataset.condition]).toEqual(["send_back", "arrived", "failed"]);
    expect(screen.getByTestId("dag-edge-label")).toHaveTextContent("failed ✓");
    expect(screen.getByTestId("dag-edge-state")).toHaveAttribute("aria-label", "arrived");
    expect(screen.getByTestId("dag-edge-state")).toHaveAttribute("title", "arrived");
  });

  it("shows a glyph-only label for an unconditional edge with a state", () => {
    renderEdge({ kind: "forward", state: "not_yet", condition: null });
    expect(screen.getByTestId("dag-edge-label")).toHaveTextContent(/^·$/);
  });

  it.each(["escalate", "re_route"] as const)("labels a %s edge with its glyph only", (kind) => {
    renderEdge({ kind, state: "wont_come", condition: "route:build" });
    expect(screen.getByTestId("dag-edge-label")).toHaveTextContent(/^✗$/);
    expect(screen.getByTestId("dag-edge-state")).toHaveAttribute("title", "won't come");
  });

  it("renders an undeclared edge without a state as today", () => {
    renderEdge({ condition: "approved" });
    expect(screen.getByTestId("dag-edge")).toHaveAttribute("data-edge-kind", "undeclared");
    expect(screen.getByTestId("dag-edge-label")).toHaveTextContent(/^approved$/);
    expect(screen.queryByTestId("dag-edge-state")).toBeNull();
  });
});
