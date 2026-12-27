import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { EdgeProps } from "@xyflow/react";
import DagEdge from "../DagEdge";
import type { DagEdgeData, DagEdgeType } from "../DagEdge";

vi.mock("@xyflow/react", () => ({
  BaseEdge: ({ className, style }: { className?: string; style?: React.CSSProperties }) => (
    <path data-testid="base-edge" className={className} style={style} />
  ),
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

  it("a flowing edge carries motion-flow and no inline animation", () => {
    renderEdge({ isActive: true, isFlowing: true, effectiveStatus: "running" });
    const path = screen.getByTestId("base-edge");
    expect(path).toHaveClass("motion-flow");
    expect(path.style.animation).toBe("");
  });

  it("an active, not flowing, edge keeps its colour and stays still", () => {
    renderEdge({ isActive: true, isFlowing: false, effectiveStatus: "awaiting_human" });
    const path = screen.getByTestId("base-edge");
    expect(path.className).not.toContain("motion-flow");
    expect(path.style.opacity).toBe("1");
  });

  it("labels are plain 11px text with no border; a send-back label is italic", () => {
    const { unmount } = renderEdge({ condition: "approved", kind: "forward" });
    const label = screen.getByTestId("dag-edge-label");
    expect(label).toHaveClass("text-[11px]", "bg-card", "text-muted-foreground");
    expect(label.className).not.toMatch(/\bborder\b/);
    expect(label.className).not.toContain("shadow-");
    expect(label.className).not.toContain("text-[9px]");
    expect(label.className).not.toContain("italic");
    unmount();
    renderEdge({ condition: "failed", kind: "send_back" });
    expect(screen.getByTestId("dag-edge-label")).toHaveClass("italic");
  });

  describe("a loop-back edge the run has not taken", () => {
    it("has no label, no state glyph and a fainter stroke", () => {
      renderEdge({ kind: "send_back", state: "not_yet", condition: "failed", quiet: true });
      expect(screen.queryByTestId("dag-edge-label")).toBeNull();
      expect(screen.queryByTestId("dag-edge-state")).toBeNull();
      expect(Number(screen.getByTestId("base-edge").style.opacity)).toBeLessThan(0.3);
    });

    it("is labelled and drawn as any edge once it is not quiet", () => {
      renderEdge({ kind: "send_back", state: "arrived", condition: "failed", quiet: false });
      expect(screen.getByTestId("dag-edge-label")).toHaveTextContent("failed ✓");
      expect(Number(screen.getByTestId("base-edge").style.opacity)).toBe(0.3);
    });

    it("a running edge never fades", () => {
      renderEdge({ kind: "send_back", condition: "failed", quiet: true, isActive: true });
      expect(screen.getByTestId("base-edge").style.opacity).toBe("1");
    });
  });
});
