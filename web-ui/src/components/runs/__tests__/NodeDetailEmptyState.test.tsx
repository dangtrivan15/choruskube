import { describe, it, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import NodeDetailEmptyState from "../NodeDetailEmptyState";
import type { GraphSnapshot, NodeExecutionResponse, RunResponse } from "@/lib/types";

vi.mock("@/hooks/useStoryRuns", () => ({
  useRunStoryTasks: vi.fn(() => ({
    data: [{ taskId: "t1", title: "T", state: "planned", branches: [], note: null, updatedAt: "2026-12-12T00:00:00Z" }],
    isLoading: false,
  })),
}));

function makeExecution(
  overrides: Partial<NodeExecutionResponse> & { templateNodeId: string; status: string },
): NodeExecutionResponse {
  return {
    id: `exec-${overrides.templateNodeId}`,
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

function makeSnapshot(nodeIds: string[]): GraphSnapshot {
  return {
    nodes: nodeIds.map((id) => ({
      template_node_id: id,
      label: id,
      executor_type: "ai",
      is_entrypoint: false,
    })),
    edges: [],
  };
}

function makeRun(overrides: Partial<RunResponse> = {}): RunResponse {
  return {
    id: "run-1",
    graphTemplateId: "tpl-1",
    templateName: "Test",
    name: null,
    status: "running",
    externalRunId: "ext-1",
    graphVersion: 1,
    graphSnapshot: null,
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

describe("NodeDetailEmptyState", () => {
  it("shows the no-snapshot message when there is no graph snapshot", () => {
    renderWithProviders(<NodeDetailEmptyState run={makeRun()} onSelectNode={vi.fn()} />);
    expect(screen.getByTestId("node-detail-empty")).toHaveTextContent("No graph snapshot.");
  });

  it("shows no sections when nothing needs attention or is running", () => {
    renderWithProviders(
      <NodeDetailEmptyState
        run={makeRun({ graphSnapshot: makeSnapshot(["a"]) })}
        onSelectNode={vi.fn()}
      />,
    );
    expect(screen.queryByText("Needs attention")).not.toBeInTheDocument();
    expect(screen.queryByText("Running")).not.toBeInTheDocument();
  });

  it("lists attention and running nodes, and clicking one calls onSelectNode with its id", async () => {
    const user = userEvent.setup();
    const onSelectNode = vi.fn();
    renderWithProviders(
      <NodeDetailEmptyState
        run={makeRun({
          graphSnapshot: makeSnapshot(["gate", "running_node"]),
          nodeExecutions: [
            makeExecution({ templateNodeId: "gate", status: "awaiting_human" }),
            makeExecution({ templateNodeId: "running_node", status: "running" }),
          ],
        })}
        onSelectNode={onSelectNode}
      />,
    );

    const needsAttention = screen.getByRole("heading", { level: 3, name: "Needs attention" });
    expect(needsAttention).toHaveAttribute("data-slot", "section-heading");
    expect(screen.getByRole("heading", { level: 3, name: "Running" })).toBeInTheDocument();
    const items = screen.getAllByTestId("node-detail-empty-item");
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item.tagName).toBe("BUTTON");
    }

    await user.click(screen.getByText("Gate"));
    expect(onSelectNode).toHaveBeenCalledWith("gate");
  });

  it("shortcuts are list rows, not lifted cards", () => {
    renderWithProviders(
      <NodeDetailEmptyState
        run={makeRun({
          graphSnapshot: makeSnapshot(["gate"]),
          nodeExecutions: [makeExecution({ templateNodeId: "gate", status: "awaiting_human" })],
        })}
        onSelectNode={vi.fn()}
      />,
    );

    const item = screen.getByTestId("node-detail-empty-item");
    expect(item).toHaveAttribute("data-slot", "list-row");
    expect(item).toHaveAttribute("data-node-id", "gate");
    expect(item).not.toHaveClass("hover-lift");
  });

  it("names itself for a screen reader with an h2 and leaves the panel's padding to the panel", () => {
    renderWithProviders(
      <NodeDetailEmptyState run={makeRun({ graphSnapshot: makeSnapshot(["a"]) })} onSelectNode={vi.fn()} />,
    );

    const heading = screen.getByRole("heading", { level: 2, name: "Node details" });
    expect(heading).toHaveClass("sr-only");
    expect(screen.getByTestId("node-detail-empty").className).not.toMatch(/\bp-4\b/);
  });

  it("the hint leaves room for the panel's close button", () => {
    renderWithProviders(
      <NodeDetailEmptyState run={makeRun({ graphSnapshot: makeSnapshot(["a"]) })} onSelectNode={vi.fn()} />,
    );
    expect(screen.getByText("Select a node in the graph to see its details.")).toHaveClass("pr-9");
  });

  it("shows the Task checklist in the panel of a story run only", () => {
    const seed: GraphSnapshot = {
      edges: [],
      nodes: [
        {
          template_node_id: "a",
          label: "a",
          executor_type: "human",
          is_entrypoint: false,
          config_overrides: { story_task_set: "seed" },
        },
      ],
    };
    const { unmount } = renderWithProviders(
      <NodeDetailEmptyState run={makeRun({ graphSnapshot: seed })} onSelectNode={vi.fn()} />,
    );
    expect(screen.getByTestId("story-task-checklist")).toBeInTheDocument();
    unmount();
    renderWithProviders(
      <NodeDetailEmptyState run={makeRun({ graphSnapshot: makeSnapshot(["a"]) })} onSelectNode={vi.fn()} />,
    );
    expect(screen.queryByTestId("story-task-checklist")).toBeNull();
  });
});
