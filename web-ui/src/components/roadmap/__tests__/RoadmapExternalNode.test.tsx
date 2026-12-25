import { describe, it, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/__tests__/test-utils";
import type { NodeProps } from "@xyflow/react";
import RoadmapExternalNode, {
  type RoadmapExternalNodeData,
  type RoadmapExternalNodeType,
} from "@/components/roadmap/RoadmapExternalNode";
import { ROADMAP_NODE_WIDTH } from "@/lib/elkLayout";

// Mirrors DagNode.test.tsx's @xyflow/react mock — only Handle/Position are
// needed to render this node in isolation (no ReactFlow pane/zoom shell).
vi.mock("@xyflow/react", () => ({
  Handle: ({ type, id }: { type: string; id?: string }) => (
    <div data-testid={id ? `handle-${id}` : `handle-${type}`} />
  ),
  Position: {
    Top: "top",
    Bottom: "bottom",
    Left: "left",
    Right: "right",
  },
}));

function renderNode(data: RoadmapExternalNodeData) {
  return renderWithProviders(
    <RoadmapExternalNode
      data={data}
      selected={false}
      id="external:other-task-1"
      type="roadmap-external"
      // Minimal required NodeProps fields RoadmapExternalNode doesn't read.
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
        width: 160,
        height: 48,
      } as unknown as Omit<NodeProps<RoadmapExternalNodeType>, "data" | "selected" | "id" | "type">)}
    />,
  );
}

describe("RoadmapExternalNode", () => {
  it("renders the blocker title and a link to its owning Epic's graph page", () => {
    renderNode({
      title: "Migrate auth service",
      epicId: "other-epic-1",
      epicTitle: "Auth Overhaul",
    });

    const link = screen.getByTestId("roadmap-external-node");
    expect(link.tagName).toBe("A");
    expect(link).toHaveTextContent("Migrate auth service");
    expect(link).toHaveTextContent("Auth Overhaul");
    expect(link).toHaveAttribute("href", "/roadmap/epics/other-epic-1/graph");
  });

  it("draws the stub from the emphasis mark, not the paused accent", () => {
    renderNode({ title: "Migrate auth service", epicId: "other-epic-1", epicTitle: "Auth Overhaul" });
    const link = screen.getByTestId("roadmap-external-node");
    expect(link.className).toContain("bg-tint-emphasis");
    expect(link.className).not.toContain("status-accent");
  });

  it("does not commit the tooltip to a blocking direction, since dedupeExternalNodes " +
    "(RoadmapGraph.tsx) collapses BLOCKING and BLOCKED blockers of the same external item " +
    "into one node and this component never receives `direction`", () => {
    renderNode({
      title: "Migrate auth service",
      epicId: "other-epic-1",
      epicTitle: "Auth Overhaul",
    });

    const link = screen.getByTestId("roadmap-external-node");
    expect(link).toHaveAttribute("title", 'Connected to "Migrate auth service" in Auth Overhaul — open that Epic\'s graph');
    expect(link.getAttribute("title")).not.toMatch(/blocked by|blocks/i);
  });

  it("the stub's dashed outline is opaque and its Epic line is 11px ink", () => {
    renderNode({ title: "Migrate auth service", epicId: "other-epic-1", epicTitle: "Auth Overhaul" });
    const link = screen.getByTestId("roadmap-external-node");
    expect(link).toHaveClass("border-dashed", "border-emphasis", `w-[${ROADMAP_NODE_WIDTH}px]`);
    expect(link).not.toHaveClass("border-emphasis/60", "shadow-sm");
    const epicLine = screen.getByText("Auth Overhaul");
    expect(epicLine).toHaveClass("text-[11px]");
    expect(epicLine).not.toHaveClass("opacity-80");
  });

  it("the stub's corners match the other roadmap nodes", () => {
    renderNode({ title: "Migrate auth service", epicId: "other-epic-1", epicTitle: "Auth Overhaul" });
    const link = screen.getByTestId("roadmap-external-node");
    expect(link).toHaveClass("rounded-lg");
    expect(link).not.toHaveClass("rounded-md");
  });
});
