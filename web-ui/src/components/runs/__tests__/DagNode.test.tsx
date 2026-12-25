import { describe, it, expect, vi } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import type { NodeProps } from "@xyflow/react";
import DagNode from "../DagNode";
import type { DagNodeData, DagNodeType } from "../DagNode";

// Mock @xyflow/react Handle component
vi.mock("@xyflow/react", () => ({
  Handle: ({ type, position, id }: { type: string; position: string; id?: string }) => (
    <div data-testid={id ? `handle-${id}` : `handle-${type}`} data-type={type} data-position={position} />
  ),
  Position: {
    Top: "top",
    Bottom: "bottom",
    Left: "left",
    Right: "right",
  },
}));

function renderDagNode(data: Partial<DagNodeData> = {}, selected = false) {
  const defaultData: DagNodeData = {
    label: "Test Node",
    executorType: "ai",
    status: "pending",
    iteration: 1,
    ...data,
  };

  // DagNode is a memo'd component exported as default, the inner component accepts NodeProps
  // We render it with the expected props structure
  return renderWithProviders(
    <DagNode
      data={defaultData}
      selected={selected}
      id="node-1"
      type="dag"
      // Provide minimal required NodeProps fields
      {...({
        dragging: false,
        zIndex: 1,
        isConnectable: true,
        positionAbsoluteX: 0,
        positionAbsoluteY: 0,
        deletable: false,
        selectable: true,
        parentId: undefined,
        sourcePosition: undefined,
        targetPosition: undefined,
        dragHandle: undefined,
        width: 200,
        height: 80,
      } as unknown as Omit<NodeProps<DagNodeType>, "data" | "selected" | "id" | "type">)}
    />
  );
}

describe("DagNode", () => {
  it("renders End as a pill with its status and no executor icon", () => {
    renderDagNode({ label: "end", executorType: "human", status: "completed", iteration: 0, isEnd: true });
    expect(screen.getByTestId("dag-node")).toHaveAttribute("data-end", "true");
    expect(screen.queryByTestId("dag-node-status-icon")).toBeNull();
    expect(screen.getByText("End")).toBeInTheDocument();
  });

  it("renders the node label", () => {
    renderDagNode({ label: "My Node" });
    expect(screen.getByText("My Node")).toBeInTheDocument();
  });

  it("renders the status text with underscores replaced", () => {
    renderDagNode({ status: "awaiting_human" });
    expect(screen.getByText("awaiting human")).toBeInTheDocument();
  });

  it("renders iteration badge when iteration > 1", () => {
    renderDagNode({ iteration: 3 });
    expect(screen.getByText("iter 3")).toBeInTheDocument();
  });

  it("does not render iteration badge when iteration is 1", () => {
    renderDagNode({ iteration: 1 });
    expect(screen.queryByText(/iter/)).not.toBeInTheDocument();
  });

  it("renders all 8 directional handles (4 target + 4 source)", () => {
    renderDagNode();
    // Target handles
    expect(screen.getByTestId("handle-target-left")).toBeInTheDocument();
    expect(screen.getByTestId("handle-target-right")).toBeInTheDocument();
    expect(screen.getByTestId("handle-target-top")).toBeInTheDocument();
    expect(screen.getByTestId("handle-target-bottom")).toBeInTheDocument();
    // Source handles
    expect(screen.getByTestId("handle-source-right")).toBeInTheDocument();
    expect(screen.getByTestId("handle-source-left")).toBeInTheDocument();
    expect(screen.getByTestId("handle-source-top")).toBeInTheDocument();
    expect(screen.getByTestId("handle-source-bottom")).toBeInTheDocument();
  });

  it("assigns correct types to handles", () => {
    renderDagNode();
    expect(screen.getByTestId("handle-target-left").dataset.type).toBe("target");
    expect(screen.getByTestId("handle-source-right").dataset.type).toBe("source");
  });

  it("renders status for completed nodes", () => {
    renderDagNode({ status: "completed" });
    expect(screen.getByText("completed")).toBeInTheDocument();
  });

  it("renders status for failed nodes", () => {
    renderDagNode({ status: "failed" });
    expect(screen.getByText("failed")).toBeInTheDocument();
  });

  it("renders status for running nodes", () => {
    renderDagNode({ status: "running" });
    expect(screen.getByText("running")).toBeInTheDocument();
  });

  it("handles unknown status gracefully (falls back to pending styles)", () => {
    renderDagNode({ status: "unknown" });
    expect(screen.getByText("unknown")).toBeInTheDocument();
  });

  it("renders cancelled status", () => {
    renderDagNode({ status: "cancelled" });
    expect(screen.getByText("cancelled")).toBeInTheDocument();
  });

  it("renders awaiting_retry status", () => {
    renderDagNode({ status: "awaiting_retry" });
    expect(screen.getByText("awaiting retry")).toBeInTheDocument();
  });

  it("renders paused status with accent color on the icon and no breathing ring", () => {
    const { container } = renderDagNode({ status: "paused" });
    // Status word is rendered in ink, not the tone color.
    const statusText = screen.getByText("paused");
    expect(statusText.className).toContain("text-foreground");
    expect(statusText.className).not.toMatch(/text-status-/);
    // The status icon carries the accent color token (not error/neutral).
    const icon = screen.getByTestId("dag-node-status-icon");
    expect(icon.className).toMatch(/text-status-accent/);
    // A paused node is not active, so it carries no breathing ring.
    expect(container.querySelector(".motion-breathe")).toBeNull();
  });

  it("paused shows the pause glyph beside its word", () => {
    renderDagNode({ status: "paused" });
    expect(screen.getByText("paused").parentElement?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });

  it("pending shows no glyph beside its word", () => {
    renderDagNode({ status: "pending" });
    expect(screen.getByText("pending").parentElement?.querySelector("svg")).toBeNull();
  });

  it("title-cases snake_case labels for human gates", () => {
    renderDagNode({ label: "approve_spec_and_plan", executorType: "human" });
    expect(screen.getByText("Approve Spec And Plan")).toBeInTheDocument();
  });

  it("title-cases labels with no prefix", () => {
    renderDagNode({ label: "code_review", executorType: "ai" });
    expect(screen.getByText("Code Review")).toBeInTheDocument();
  });

  it("renders the five named states with distinct status-icon token classes, all-ink status words", () => {
    const FIVE_NAMED_STATES = ["completed", "failed", "running", "awaiting_human", "pending"];
    const classes = FIVE_NAMED_STATES.map((status) => {
      const { container } = renderDagNode({ status, label: `node-${status}` });
      const word = within(container).getByText(status.replace(/_/g, " "));
      expect(word.className).toContain("text-foreground");
      expect(word.className).not.toMatch(/text-status-/);
      return within(container).getByTestId("dag-node-status-icon").className;
    });
    const tokenClasses = classes.map((c) => c.match(/text-status-\S+/)?.[0]);
    expect(tokenClasses.every(Boolean)).toBe(true);
    expect(new Set(tokenClasses).size).toBe(FIVE_NAMED_STATES.length);
  });

  it("running carries the active-state breathing ring", () => {
    const { container } = renderDagNode({ status: "running" });
    expect(container.querySelector(".motion-breathe")).not.toBeNull();
  });

  it("awaiting_human carries the active-state breathing ring", () => {
    const { container } = renderDagNode({ status: "awaiting_human" });
    expect(container.querySelector(".motion-breathe")).not.toBeNull();
  });

  it("finalizing carries the active-state breathing ring and reads as a word", () => {
    const { container } = renderDagNode({ status: "finalizing" });
    expect(container.querySelector(".motion-breathe")).not.toBeNull();
    expect(within(container).getByText("finalizing")).toBeInTheDocument();
  });

  it("pending does not carry the active-state breathing ring", () => {
    const { container } = renderDagNode({ status: "pending" });
    expect(container.querySelector(".motion-breathe")).toBeNull();
  });

  it("completed does not carry the active-state breathing ring", () => {
    const { container } = renderDagNode({ status: "completed" });
    expect(container.querySelector(".motion-breathe")).toBeNull();
  });

  it("truncates the label and shows the formatted full label on hover", async () => {
    const user = userEvent.setup();
    renderDagNode({ label: "draft_spec_and_plan" });

    const label = screen.getByText("Draft Spec And Plan");
    expect(label).toHaveClass("truncate");

    await user.hover(label);
    await waitFor(() => {
      expect(screen.getAllByText("Draft Spec And Plan").length).toBeGreaterThanOrEqual(2);
    });
  });

  it("marks data-selected true when selected", () => {
    renderDagNode({}, true);
    expect(screen.getByTestId("dag-node")).toHaveAttribute("data-selected", "true");
  });

  it("marks data-selected false when not selected", () => {
    renderDagNode({}, false);
    expect(screen.getByTestId("dag-node")).toHaveAttribute("data-selected", "false");
  });

  it("a node is a tint with no border and no shadow", () => {
    renderDagNode({ status: "completed" });
    const node = screen.getByTestId("dag-node");
    expect(node).toHaveClass("bg-tint-status-success");
    expect(node.className).not.toMatch(/\bborder(-\d)?\b/);
    expect(node.className).not.toContain("shadow-");
    expect(node.className).not.toContain("transition-shadow");
  });

  it("pending and paused take the well", () => {
    for (const status of ["pending", "paused"]) {
      const { unmount } = renderDagNode({ status });
      const node = screen.getByTestId("dag-node");
      expect(node).toHaveClass("bg-well");
      expect(node.className).not.toContain("bg-tint-");
      unmount();
    }
  });

  it("a routing hub keeps a dashed edge", () => {
    renderDagNode({ isRoutingHub: true, status: "pending" });
    const node = screen.getByTestId("dag-node");
    expect(node).toHaveClass("border", "border-dashed", "border-muted-foreground");
  });

  it("selected wears the iris ring offset in the canvas tone", () => {
    renderDagNode({}, true);
    expect(screen.getByTestId("dag-node")).toHaveClass("ring-2", "ring-ring", "ring-offset-2", "ring-offset-card");
  });

  it("a clickable node lifts, End does not", () => {
    const { unmount } = renderDagNode({ status: "completed" });
    expect(screen.getByTestId("dag-node")).toHaveClass("hover-lift");
    unmount();
    renderDagNode({ label: "end", status: "completed", isEnd: true, iteration: 0 });
    expect(screen.getByTestId("dag-node").className).not.toContain("hover-lift");
  });

  it("enterIndex sets the rise and its stagger", () => {
    const { unmount } = renderDagNode({ enterIndex: 3 });
    const node = screen.getByTestId("dag-node");
    expect(node).toHaveClass("motion-enter");
    expect(node.style.getPropertyValue("--enter-i")).toBe("3");
    unmount();
    renderDagNode({});
    expect(screen.getByTestId("dag-node").className).not.toContain("motion-enter");
  });

  it("the iteration chip is at least 11px, in foreground ink", () => {
    renderDagNode({ iteration: 3 });
    const chip = screen.getByText("iter 3");
    expect(chip).toHaveClass("text-[11px]", "text-foreground");
    expect(chip.className).not.toContain("text-muted-foreground");
    expect(chip.className).not.toContain("text-[10px]");
  });
});
