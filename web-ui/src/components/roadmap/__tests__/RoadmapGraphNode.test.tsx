import { describe, it, expect, vi } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import type { NodeProps } from "@xyflow/react";
import RoadmapGraphNode from "../RoadmapGraphNode";
import type { RoadmapGraphNodeData, RoadmapGraphNodeType } from "../RoadmapGraphNode";
import { ROADMAP_NODE_HEIGHT, ROADMAP_NODE_WIDTH } from "@/lib/elkLayout";

// Mock @xyflow/react's Handle the same way DagNode.test.tsx does — real
// Handle attaches pointer/zoom internals RunDag's own tests avoid for the
// same reason (see that file's mock for the full rationale).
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

function renderNode(data: Partial<RoadmapGraphNodeData> = {}, selected = false) {
  const defaultData: RoadmapGraphNodeData = {
    label: "Test Item",
    itemType: "task",
    status: "backlog",
    ...data,
  };

  return renderWithProviders(
    <RoadmapGraphNode
      id="node-1"
      data={defaultData}
      selected={selected}
      type="roadmap"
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
      } as unknown as Omit<NodeProps<RoadmapGraphNodeType>, "id" | "data" | "selected" | "type">)}
    />,
  );
}

describe("RoadmapGraphNode status coloring", () => {
  it("backlog maps to the neutral token on the icon, ink on the word", () => {
    renderNode({ status: "backlog" });
    const statusText = screen.getByText("backlog");
    expect(statusText.className).toContain("text-foreground");
    expect(statusText.className).not.toMatch(/text-status-/);
    expect(screen.getByTestId("roadmap-graph-node-status-icon").className).toMatch(/text-status-neutral/);
  });

  it("in_progress maps to the info token on the icon, ink on the word", () => {
    renderNode({ status: "in_progress" });
    const statusText = screen.getByText("in progress");
    expect(statusText.className).toContain("text-foreground");
    expect(screen.getByTestId("roadmap-graph-node-status-icon").className).toMatch(/text-status-info/);
  });

  it("done maps to the success token on the icon, ink on the word", () => {
    renderNode({ status: "done" });
    const statusText = screen.getByText("done");
    expect(statusText.className).toContain("text-foreground");
    expect(screen.getByTestId("roadmap-graph-node-status-icon").className).toMatch(/text-status-success/);
  });

  it("rolled_out (the container terminal stage) also maps to the success token on the icon", () => {
    renderNode({ status: "rolled_out" });
    const statusText = screen.getByText("rolled out");
    expect(statusText.className).toContain("text-foreground");
    expect(screen.getByTestId("roadmap-graph-node-status-icon").className).toMatch(/text-status-success/);
  });

  it("backlog, in_progress, and done/rolled_out resolve to pairwise-distinct icon tokens", () => {
    const statuses = ["backlog", "in_progress", "done", "rolled_out"];
    const tokens = statuses.map((status) => {
      const { container } = renderNode({ status, label: `item-${status}` });
      const text = within(container).getByText(status.replace(/_/g, " "));
      expect(text.className).toContain("text-foreground");
      const icon = within(container).getByTestId("roadmap-graph-node-status-icon");
      return icon.className.match(/text-status-\S+/)?.[0];
    });
    expect(tokens.every(Boolean)).toBe(true);
    // done and rolled_out share the success token by design (both are
    // terminal states); backlog/in_progress/{done,rolled_out} must still be
    // three distinct token families.
    expect(new Set(tokens).size).toBe(3);
  });

  it("the blocked badge is the shared Blocked pill", () => {
    renderNode({ readiness: "BLOCKED" });
    const badge = screen.getByTestId("roadmap-graph-node-blocked-badge");
    expect(badge).toHaveAttribute("title", "Blocked by an unfinished dependency");
    expect(badge).toHaveAttribute("data-slot", "badge");
    expect(badge).toHaveTextContent("Blocked");
    expect(badge.querySelector("svg.lucide-lock")).not.toBeNull();
    expect(badge.className).toContain("bg-tint-status-warning");
    expect(badge.className).toContain("text-foreground");
  });

  it("a ready node does not show the blocked badge", () => {
    renderNode({ readiness: "READY" });
    expect(screen.queryByTestId("roadmap-graph-node-blocked-badge")).not.toBeInTheDocument();
  });

  it("hovering the label shows the full label", async () => {
    const user = userEvent.setup();
    renderNode({ label: "A very long item label that would otherwise be truncated" });

    await user.hover(screen.getByText("A very long item label that would otherwise be truncated"));

    await waitFor(() => {
      expect(
        screen.getAllByText("A very long item label that would otherwise be truncated").length,
      ).toBeGreaterThanOrEqual(2);
    });
  });
});

describe("RoadmapGraphNode layout", () => {
  it("a node is the size ELK lays it out at", () => {
    renderNode();
    const node = screen.getByTestId("roadmap-graph-node");
    expect(node).toHaveClass(`w-[${ROADMAP_NODE_WIDTH}px]`, `h-[${ROADMAP_NODE_HEIGHT}px]`);
  });

  it("a neutral node is the well with a 1px neutral edge", () => {
    for (const status of ["backlog", "paused"]) {
      const { unmount } = renderNode({ status });
      const neutral = screen.getByTestId("roadmap-graph-node");
      expect(neutral).toHaveClass("bg-well", "border", "border-status-neutral");
      expect(neutral).not.toHaveClass("border-2", "shadow-sm", "transition-shadow");
      expect([...neutral.classList].filter((c) => c.startsWith("border"))).toEqual(["border", "border-status-neutral"]);
      unmount();
    }
  });

  it("a toned node is a borderless tint", () => {
    for (const [status, tint] of [
      ["in_progress", "bg-tint-status-info"],
      ["done", "bg-tint-status-success"],
    ]) {
      const { unmount } = renderNode({ status });
      const toned = screen.getByTestId("roadmap-graph-node");
      expect(toned).toHaveClass(tint);
      expect(toned).not.toHaveClass("bg-well");
      expect([...toned.classList].filter((c) => c.startsWith("border"))).toEqual([]);
      unmount();
    }
  });

  it("a selected node rings in iris offset in the canvas tone", () => {
    const { unmount } = renderNode({}, true);
    const selected = screen.getByTestId("roadmap-graph-node");
    expect(selected).toHaveClass("ring-2", "ring-ring", "ring-offset-card");
    expect(selected).not.toHaveClass("ring-offset-background");
    expect(selected).toHaveAttribute("data-selected", "true");
    unmount();

    renderNode({}, false);
    const resting = screen.getByTestId("roadmap-graph-node");
    expect(resting).toHaveAttribute("data-selected", "false");
    expect(resting).not.toHaveClass("ring-2");
  });

  it("priority and Blocked share the last row, and the child count sits beside the status", () => {
    const { container } = renderNode({ readiness: "BLOCKED", childCount: 3, priority: "medium" });
    const priority = screen.getByTestId("roadmap-graph-node-priority");
    const blocked = screen.getByTestId("roadmap-graph-node-blocked-badge");
    const childCount = screen.getByTestId("roadmap-graph-node-child-count");
    const status = container.querySelector("span.capitalize")!;
    expect(priority.parentElement).toBe(blocked.parentElement);
    expect(childCount.parentElement).toContainElement(status as HTMLElement);
    expect(priority.parentElement).not.toBe(childCount.parentElement);
  });

  it("no fact is set below 11px", () => {
    const { container } = renderNode({ readiness: "BLOCKED", childCount: 3, priority: "high" });
    expect(container.querySelectorAll('[class*="text-[10px]"], [class*="text-[9px]"]')).toHaveLength(0);
  });

  it("the child count is ink, not muted, on the tint", () => {
    renderNode({ childCount: 3 });
    const childCount = screen.getByTestId("roadmap-graph-node-child-count");
    expect(childCount).toHaveClass("text-foreground");
    expect(childCount).not.toHaveClass("text-muted-foreground");
  });

  it("the collapse chevron is ink, not muted, on the tint", () => {
    renderNode({ childCount: 3 });
    const toggle = screen.getByTestId("roadmap-graph-node-toggle-collapse");
    expect(toggle).toHaveClass("text-foreground", "hover:bg-wash");
    expect(toggle).not.toHaveClass("text-muted-foreground");
  });
});
