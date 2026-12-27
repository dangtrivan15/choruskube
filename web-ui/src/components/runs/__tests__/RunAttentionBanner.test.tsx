import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RunAttentionBanner from "../RunAttentionBanner";
import { enterStyle } from "@/lib/motion";
import type { GraphSnapshot, NodeExecutionResponse, RunResponse } from "@/lib/types";

function exec(templateNodeId: string, status: string, over: Partial<NodeExecutionResponse> = {}): NodeExecutionResponse {
  return {
    id: `exec-${templateNodeId}`,
    templateNodeId,
    status,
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
    ...over,
  };
}

function makeRun(status: string, executions: NodeExecutionResponse[]): RunResponse {
  return {
    id: "run-1",
    graphTemplateId: "tpl",
    templateName: "Feature Dev",
    name: null,
    status,
    externalRunId: "ext",
    graphVersion: 1,
    graphSnapshot: {
      nodes: [
        { template_node_id: "gate", label: "review_gate", executor_type: "human", is_entrypoint: false },
        { template_node_id: "build", label: "build_step", executor_type: "ai", is_entrypoint: false },
      ],
      edges: [],
    },
    startedAt: null,
    completedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    nodeExecutions: executions,
    pullRequests: [],
    promptText: null,
    task: null,
    autopilotId: null,
    storySpecVersion: null,
    artifactsExpiredAt: null,
    softwareProject: null,
  };
}

const failedExec = exec("build", "failed", {
  completedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  errorMessage: "Tests failed: 3\nstack trace line",
});

describe("RunAttentionBanner", () => {
  it("renders nothing when no node needs attention", () => {
    const { container } = render(
      <RunAttentionBanner run={makeRun("running", [exec("build", "running")])} onSelectNode={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("a failed node: error tone, its label, when it failed, the error's first line, and View logs selects it", async () => {
    const user = userEvent.setup();
    const onSelectNode = vi.fn();
    render(<RunAttentionBanner run={makeRun("awaiting_retry", [failedExec])} onSelectNode={onSelectNode} />);

    const banner = screen.getByTestId("run-attention-banner");
    expect(banner.querySelector("[data-tone]")).toHaveAttribute("data-tone", "error");
    expect(banner.textContent).toBe("Build Step failed 5 minutes ago — Tests failed: 3 View logs");
    expect(banner.querySelector("time")).toHaveTextContent("5 minutes ago");
    expect(banner.querySelector("[role]")).toBeNull();

    await user.click(screen.getByRole("button", { name: "View logs" }));
    expect(onSelectNode).toHaveBeenCalledWith("build");
  });

  it("a failed node with no completion time reads without one", () => {
    const failed = exec("build", "failed", { errorMessage: "Tests failed: 3" });
    render(<RunAttentionBanner run={makeRun("awaiting_retry", [failed])} onSelectNode={vi.fn()} />);

    expect(screen.getByTestId("run-attention-banner").textContent).toBe("Build Step failed — Tests failed: 3 View logs");
  });

  it("hides when the one node waiting on a person is the one the header's Review button opens", () => {
    const gate = exec("gate", "awaiting_human", { startedAt: new Date(Date.now() - 3 * 60_000).toISOString() });
    const { container } = render(<RunAttentionBanner run={makeRun("awaiting_human", [gate])} onSelectNode={vi.fn()} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("a waiting gate with no start time says it is waiting, without a dangling 'for'", () => {
    const run = { ...makeRun("running", [exec("gate", "awaiting_human")]) };
    render(<RunAttentionBanner run={run} onSelectNode={vi.fn()} />);

    expect(screen.getByTestId("run-attention-banner").textContent).toBe("Review Gate is waiting for review Review");
  });

  it("a waiting gate on a run that is not awaiting a human says why, with a Review link, since the header has no Review button", async () => {
    const user = userEvent.setup();
    const onSelectNode = vi.fn();
    const gate = exec("gate", "awaiting_human", { startedAt: new Date(Date.now() - 3 * 60_000).toISOString() });
    render(<RunAttentionBanner run={makeRun("running", [gate])} onSelectNode={onSelectNode} />);

    const banner = screen.getByTestId("run-attention-banner");
    expect(banner.querySelector("[data-tone]")).toHaveAttribute("data-tone", "warning");
    expect(banner.textContent).toBe("Review Gate has been waiting for review for 3 minutes Review");
    await user.click(screen.getByTestId("run-attention-button"));
    expect(onSelectNode).toHaveBeenCalledWith("gate");
  });

  it("two waiting gates keep the banner, because the header's button opens only the first", () => {
    const snapshot: GraphSnapshot = {
      nodes: [
        { template_node_id: "gate", label: "review_gate", executor_type: "human", is_entrypoint: false },
        { template_node_id: "gate2", label: "second_gate", executor_type: "human", is_entrypoint: false },
      ],
      edges: [],
    };
    const run = {
      ...makeRun("awaiting_human", [exec("gate", "awaiting_human"), exec("gate2", "awaiting_human")]),
      graphSnapshot: snapshot,
    };
    render(<RunAttentionBanner run={run} onSelectNode={vi.fn()} />);

    expect(screen.getByTestId("run-attention-banner")).toHaveTextContent("+1 more");
  });

  it("a gate on an awaiting-retry run keeps its Review link, because the header's action there is Retry", async () => {
    const user = userEvent.setup();
    const onSelectNode = vi.fn();
    const gate = exec("gate", "awaiting_human", { startedAt: new Date().toISOString() });
    render(<RunAttentionBanner run={makeRun("awaiting_retry", [gate, failedExec])} onSelectNode={onSelectNode} />);

    await user.click(screen.getByTestId("run-attention-button"));
    expect(onSelectNode).toHaveBeenCalledWith("gate");
  });

  it("a gate and a failed node: it leads with the gate, says +1 more, and its Review link selects the gate", async () => {
    const user = userEvent.setup();
    const onSelectNode = vi.fn();
    const gate = exec("gate", "awaiting_human", { startedAt: new Date().toISOString() });
    render(<RunAttentionBanner run={makeRun("running", [gate, failedExec])} onSelectNode={onSelectNode} />);

    const banner = screen.getByTestId("run-attention-banner");
    expect(banner.textContent).toBe("Review Gate has been waiting for review for less than a minute +1 more Review");
    await user.click(screen.getByRole("button", { name: "Review" }));
    expect(onSelectNode).toHaveBeenCalledWith("gate");
  });

  it("its text is never muted", () => {
    render(<RunAttentionBanner run={makeRun("awaiting_retry", [failedExec])} onSelectNode={vi.fn()} />);
    const banner = screen.getByTestId("run-attention-banner");
    expect(banner.querySelector(".text-muted-foreground")).toBeNull();
  });

  it("it carries the page-enter rise it is given", () => {
    render(
      <RunAttentionBanner
        run={makeRun("awaiting_retry", [failedExec])}
        onSelectNode={vi.fn()}
        className="motion-enter"
        style={enterStyle(1)}
      />,
    );
    const banner = screen.getByTestId("run-attention-banner");
    expect(banner).toHaveClass("motion-enter");
    expect(banner.style.getPropertyValue("--enter-i")).toBe("1");
  });
});
