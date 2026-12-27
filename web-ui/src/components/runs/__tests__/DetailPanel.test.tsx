import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useQuery } from "@tanstack/react-query";
import { createTestHookWrapper, renderWithProviders } from "@/__tests__/test-utils";
import { useArtifacts } from "@/hooks/useArtifacts";
import DetailPanel from "../DetailPanel";
import { useStompSubscription } from "@/hooks/useStompSubscription";
import type { ArtifactEntry, GateStampResponse, RunResponse } from "@/lib/types";

let mockGateStamps: GateStampResponse[] = [];

vi.mock("@/hooks/useRuns", () => ({
  useSignalNode: vi.fn(() => ({
    mutate: vi.fn(),
    isPending: false,
  })),
  useRetryNode: vi.fn(() => ({
    mutate: vi.fn(),
    isPending: false,
  })),
  useReviewHistory: vi.fn(() => ({
    data: [],
    isLoading: false,
  })),
  useNodeLogs: vi.fn(() => ({
    data: [],
    isLoading: false,
  })),
}));

vi.mock("@/hooks/useGateStamps", () => ({
  useGateStamps: vi.fn(() => ({ data: mockGateStamps })),
}));

vi.mock("@/hooks/useArtifacts", () => ({
  useArtifacts: vi.fn(() => ({
    data: [],
    isLoading: false,
  })),
  useArtifactContent: vi.fn(() => ({
    data: undefined,
    isLoading: false,
  })),
  useArtifactsForGroups: vi.fn(() => []),
}));

vi.mock("../ArtifactList", () => ({
  default: ({ groups }: { runId: string; groups: unknown[] }) => (
    <div data-testid="artifact-list-mock">ArtifactList ({groups.length} groups)</div>
  ),
}));

vi.mock("@/hooks/useStompSubscription", () => ({ useStompSubscription: vi.fn() }));

vi.mock("@/hooks/useStorySubscription", () => ({
  useStorySubscription: vi.fn(),
}));

vi.mock("@/hooks/useExecutionLogs", () => ({
  useExecutionLogs: vi.fn(() => ({
    data: [],
    isLoading: false,
  })),
}));

function makeRun(overrides: Partial<RunResponse> = {}): RunResponse {
  return {
    id: "run-1",
    graphTemplateId: "tpl-1",
    templateName: "Test Template",
    name: null,
    status: "awaiting_human",
    externalRunId: "ext-1",
    graphVersion: 1,
    graphSnapshot: {
      nodes: [
        {
          template_node_id: "node-1",
          label: "Review Gate",
          executor_type: "human",
          is_entrypoint: false,
        },
      ],
      edges: [],
    },
    startedAt: null,
    completedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    nodeExecutions: [
      {
        id: "exec-1",
        templateNodeId: "node-1",
        status: "awaiting_human",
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
      },
    ],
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

describe("DetailPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGateStamps = [];
    const none: ArtifactEntry[] = [];
    vi.mocked(useArtifacts).mockReturnValue({ data: none, isLoading: false } as ReturnType<typeof useArtifacts>);
  });

  it("the header names the node by its label once, keeping the raw label in data-label", () => {
    const base = makeRun();
    renderWithProviders(
      <DetailPanel
        run={makeRun({
          graphSnapshot: {
            nodes: [{ template_node_id: "node-1", label: "approve_plan", executor_type: "human", is_entrypoint: false }],
            edges: [],
          },
          nodeExecutions: base.nodeExecutions,
        })}
        nodeId="node-1"
      />,
    );

    const label = screen.getByTestId("detail-node-label");
    expect(label).toHaveTextContent("Approve Plan");
    expect(label).toHaveAttribute("data-label", "approve_plan");
    expect(label.tagName).toBe("H2");
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(1);
    expect(screen.getAllByText("Approve Plan")).toHaveLength(1);
  });

  it("status reads as words", () => {
    renderWithProviders(<DetailPanel run={makeRun()} nodeId="node-1" />);
    expect(screen.getByTestId("detail-node-status")).toHaveTextContent("awaiting human");
  });

  it("the node's facts sit on one meta line, and the Started/Pod rows are gone", () => {
    const base = makeRun();
    renderWithProviders(
      <DetailPanel
        run={makeRun({
          status: "completed",
          nodeExecutions: [
            {
              ...base.nodeExecutions[0],
              status: "completed",
              iteration: 2,
              startedAt: "2026-01-01T10:00:00Z",
              completedAt: "2026-01-01T10:02:30Z",
              podName: "pod-abc",
            },
          ],
        })}
        nodeId="node-1"
      />,
    );

    const meta = screen.getByTestId("detail-node-meta");
    expect(meta).toHaveTextContent("Human");
    expect(meta).toHaveTextContent("Iteration 2");
    expect(meta).toHaveTextContent(/Started Jan 1/);
    expect(meta).toHaveTextContent("Ran 2 minutes 30 seconds");
    expect(within(meta).getByText("pod-abc")).toHaveClass("font-mono");
    expect(screen.queryByText("Completed")).not.toBeInTheDocument();
    expect(screen.queryByText("Pod")).not.toBeInTheDocument();
    expect(screen.queryByText("Started")).not.toBeInTheDocument();
  });

  it("a first iteration says no iteration", () => {
    renderWithProviders(<DetailPanel run={makeRun()} nodeId="node-1" />);
    expect(screen.getByTestId("detail-node-meta")).not.toHaveTextContent("Iteration");
  });

  it("sections are h3 and nothing draws a separator", () => {
    vi.mocked(useArtifacts).mockReturnValue({
      data: [{ name: "report.md", size: 64, lastModified: "2026-01-01T00:00:00Z" }],
      isLoading: false,
    } as ReturnType<typeof useArtifacts>);
    const base = makeRun();
    const { container } = renderWithProviders(
      <DetailPanel
        run={makeRun({
          status: "completed",
          nodeExecutions: [{ ...base.nodeExecutions[0], status: "completed", result: "All done" }],
        })}
        nodeId="node-1"
      />,
    );

    const headings = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual(expect.arrayContaining(["Result", "Logs"]));
    expect(screen.getByRole("heading", { level: 3, name: /^Artifacts/ })).toBeInTheDocument();
    expect(screen.queryAllByRole("heading", { level: 4 })).toHaveLength(0);
    expect(container.querySelector("[data-slot=separator]")).toBeNull();
    expect(container.querySelector(".border-t")).toBeNull();
    expect(screen.getByTestId("detail-panel")).not.toHaveClass("overflow-hidden");
  });

  it("markdown in the panel starts at h4", () => {
    const base = makeRun();
    renderWithProviders(
      <DetailPanel
        run={makeRun({
          status: "completed",
          nodeExecutions: [{ ...base.nodeExecutions[0], status: "completed", result: "# Outcome" }],
        })}
        nodeId="node-1"
      />,
    );

    expect(screen.getByRole("heading", { level: 4, name: "Outcome" })).toBeInTheDocument();
  });

  it("a waiting gate says its label, status and iteration once", () => {
    const base = makeRun();
    renderWithProviders(
      <DetailPanel
        run={makeRun({ nodeExecutions: [{ ...base.nodeExecutions[0], iteration: 2 }] })}
        nodeId="node-1"
      />,
    );

    expect(screen.getAllByText("Review Gate")).toHaveLength(1);
    expect(screen.getAllByText("Iteration 2")).toHaveLength(1);
    expect(screen.queryByText("Awaiting Review")).not.toBeInTheDocument();
  });

  it("the header leaves room for the panel's close button", () => {
    renderWithProviders(<DetailPanel run={makeRun()} nodeId="node-1" />);
    expect(screen.getByTestId("detail-node-label").closest("header")).toHaveClass("pr-9");
  });

  it("a paused node's status badge shows the pause glyph beside its word", () => {
    const base = makeRun();
    renderWithProviders(
      <DetailPanel run={makeRun({ nodeExecutions: [{ ...base.nodeExecutions[0], status: "paused" }] })} nodeId="node-1" />,
    );

    const badge = screen.getByTestId("detail-node-status");
    expect(badge).toHaveTextContent("paused");
    expect(within(badge).getByText("paused").parentElement?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });

  it("a failed node's error block is a Card keeping the error tint and no error outline", () => {
    const base = makeRun();
    renderWithProviders(
      <DetailPanel
        run={makeRun({
          nodeExecutions: [{ ...base.nodeExecutions[0], status: "failed", errorMessage: "boom" }],
        })}
        nodeId="node-1"
      />,
    );

    const pre = screen.getByTestId("detail-node-error").querySelector("pre");
    expect(pre).toHaveAttribute("data-slot", "card");
    expect(pre).toHaveClass("bg-tint-status-error");
    expect(pre?.className).not.toMatch(/border-status-error/);
  });

  describe("Retry this node", () => {
    function failedRun(nodeIds: string[]) {
      const base = makeRun();
      return makeRun({
        status: "awaiting_retry",
        graphSnapshot: {
          nodes: nodeIds.map((id) => ({
            template_node_id: id,
            label: id,
            executor_type: "ai",
            is_entrypoint: false,
          })),
          edges: [],
        },
        nodeExecutions: nodeIds.map((id) => ({
          ...base.nodeExecutions[0],
          id: `exec-${id}`,
          templateNodeId: id,
          status: "failed",
          errorMessage: "boom",
        })),
      });
    }

    it("a failed node the header retries offers no second Retry", () => {
      renderWithProviders(<DetailPanel run={failedRun(["node-1"])} nodeId="node-1" />);

      expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    });

    it("another failed node keeps Retry this node", () => {
      renderWithProviders(<DetailPanel run={failedRun(["node-1", "node-2"])} nodeId="node-2" />);

      expect(screen.getByRole("button", { name: "Retry this node" })).toBeInTheDocument();
    });
  });

  it("a pending node's status badge shows no glyph", () => {
    const base = makeRun();
    renderWithProviders(
      <DetailPanel run={makeRun({ nodeExecutions: [{ ...base.nodeExecutions[0], status: "pending" }] })} nodeId="node-1" />,
    );

    const badge = screen.getByTestId("detail-node-status");
    expect(badge).toHaveTextContent("pending");
    expect(badge.querySelector("svg")).toBeNull();
  });

  it("renders HumanGatePanel for awaiting_human status without requiredArtifacts", () => {
    const run = makeRun();
    renderWithProviders(<DetailPanel run={run} nodeId="node-1" />);

    expect(screen.getByTestId("gate-approve-button")).toBeInTheDocument();
  });

  it("renders the merge-on-approval notice when the snapshot node declares merge_pull_requests", () => {
    const run = makeRun({
      graphSnapshot: {
        nodes: [
          {
            template_node_id: "node-1",
            label: "final_approval",
            executor_type: "human",
            is_entrypoint: false,
            config_overrides: { merge_pull_requests: "squash" },
          },
        ],
        edges: [],
      },
      pullRequests: [
        {
          id: "pr-1",
          workflowRunId: "run-1",
          gitRepoId: "repo-1",
          nodeExecutionId: null,
          prUrl: "https://github.com/org/repo/pull/1",
          prNumber: 1,
          title: "feat: x",
          repoName: "repo",
          repoUrl: "https://github.com/org/repo",
          createdAt: "2026-01-01T00:00:00Z",
          state: "open",
          mergedAt: null,
        },
      ],
    });
    renderWithProviders(<DetailPanel run={run} nodeId="node-1" />);

    expect(screen.getByTestId("merge-on-approval-notice")).toBeInTheDocument();
  });

  it("renders no merge-on-approval notice for a gate without the key", () => {
    const run = makeRun();
    renderWithProviders(<DetailPanel run={run} nodeId="node-1" />);

    expect(screen.queryByTestId("merge-on-approval-notice")).not.toBeInTheDocument();
  });

  it("passes requiredArtifacts to HumanGatePanel when non-null and status is awaiting_human", () => {
    const requiredArtifacts = [
      {
        nodeExecutionId: "exec-pred-1",
        nodeLabel: "Planning Node",
        artifacts: [{ name: "spec_and_plan.md", description: "Spec and plan", required: false }],
      },
    ];
    const run = makeRun({
      nodeExecutions: [
        {
          id: "exec-1",
          templateNodeId: "node-1",
          status: "awaiting_human",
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
          requiredArtifacts,
          candidateBreakdown: null,
        },
      ],
    });

    renderWithProviders(<DetailPanel run={run} nodeId="node-1" />);

    // ArtifactList is rendered with the requiredArtifacts groups
    expect(screen.getByTestId("artifact-list-mock")).toBeInTheDocument();
    expect(screen.getByText("ArtifactList (1 groups)")).toBeInTheDocument();
  });

  it("passes candidateBreakdown to HumanGatePanel when non-null and status is awaiting_human", async () => {
    // Regression coverage: HumanGatePanel accepts a candidateBreakdown prop (the Roadmap
    // Provisioner editable breakdown), but DetailPanel previously never forwarded it from
    // the node execution — this asserts the wiring end-to-end via the real breakdown editor.
    const candidateBreakdown = {
      milestones: [],
      epics: [
        {
          title: "Add dark mode",
          description: "Support a dark theme across the app",
          motivation: "Users have asked for this repeatedly",
          repos: ["repo-a"],
          priority: "High",
          stories: [],
        },
      ],
      dependencies: [],
    };
    const run = makeRun({
      nodeExecutions: [
        {
          id: "exec-1",
          templateNodeId: "node-1",
          status: "awaiting_human",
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
          candidateBreakdown,
        },
      ],
    });

    renderWithProviders(<DetailPanel run={run} nodeId="node-1" />);

    await userEvent.setup().click(screen.getByTestId("candidate-view-cards"));
    expect(screen.getByTestId("roadmap-candidate-breakdown")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Add dark mode")).toBeInTheDocument();
  });

  it("does not leak one node's edited candidates into another node's breakdown editor", async () => {
    // Regression coverage: when a run has two nodes simultaneously awaiting_human
    // (parallel DAG branches) and the reviewer switches focus between them via
    // `nodeId`, DetailPanel previously reused the same HumanGatePanel instance
    // (no `key`), so React preserved node A's local `editedCandidates` state
    // across the prop swap — a reviewer who edited node A's breakdown and then
    // selected node B would silently submit node A's edits against node B's
    // decision. HumanGatePanel is now keyed by node execution id so switching
    // nodes remounts the panel and resets its local state.
    const user = userEvent.setup();
    const run = makeRun({
      graphSnapshot: {
        nodes: [
          {
            template_node_id: "node-1",
            label: "Review Gate A",
            executor_type: "human",
            is_entrypoint: false,
          },
          {
            template_node_id: "node-2",
            label: "Review Gate B",
            executor_type: "human",
            is_entrypoint: false,
          },
        ],
        edges: [],
      },
      nodeExecutions: [
        {
          id: "exec-1",
          templateNodeId: "node-1",
          status: "awaiting_human",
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
          candidateBreakdown: {
            milestones: [],
            epics: [
              { title: "Epic A", description: "d", motivation: "m", repos: ["repo-a"], priority: "High", stories: [] },
            ],
            dependencies: [],
          },
        },
        {
          id: "exec-2",
          templateNodeId: "node-2",
          status: "awaiting_human",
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
          candidateBreakdown: {
            milestones: [],
            epics: [
              { title: "Epic B", description: "d", motivation: "m", repos: ["repo-a"], priority: "High", stories: [] },
            ],
            dependencies: [],
          },
        },
      ],
    });

    const { rerender } = renderWithProviders(<DetailPanel run={run} nodeId="node-1" />);

    await user.click(screen.getByTestId("candidate-view-cards"));
    const titleInputA = screen.getByTestId("candidate-epic-title-0") as HTMLInputElement;
    expect(titleInputA).toHaveValue("Epic A");
    await user.clear(titleInputA);
    await user.type(titleInputA, "Edited Epic A");
    expect(screen.getByTestId("candidate-epic-title-0")).toHaveValue("Edited Epic A");

    rerender(<DetailPanel run={run} nodeId="node-2" />);

    // Node B's own breakdown is shown, not node A's edited (or unedited) title.
    await user.click(screen.getByTestId("candidate-view-cards"));
    const titleInputB = screen.getByTestId("candidate-epic-title-0");
    expect(titleInputB).toHaveValue("Epic B");
    expect(screen.queryByDisplayValue("Edited Epic A")).not.toBeInTheDocument();
  });

  it("falls back to graph-walk predecessors when requiredArtifacts is null", () => {
    // When requiredArtifacts is null, DetailPanel calls findPredecessorOutputs
    // which walks the graph snapshot edges. With no edges, predecessorOutputs is [].
    const run = makeRun();
    // requiredArtifacts is already null in makeRun defaults
    renderWithProviders(<DetailPanel run={run} nodeId="node-1" />);

    // In legacy mode with no predecessors, "Previous Step Output" section is absent
    expect(screen.queryByText("Previous Step Output")).not.toBeInTheDocument();
  });

  it("shows legacy Previous Step Output when requiredArtifacts is null and predecessor exists", () => {
    // Build a run with a predecessor edge so findPredecessorOutputs returns data
    const run = makeRun({
      graphSnapshot: {
        nodes: [
          {
            template_node_id: "node-1",
            label: "Review Gate",
            executor_type: "human",
            is_entrypoint: false,
          },
          {
            template_node_id: "node-pred",
            label: "AI Step",
            executor_type: "ai",
            is_entrypoint: true,
          },
        ],
        edges: [
          { template_edge_id: "edge-1", source_node_id: "node-pred", target_node_id: "node-1", condition: null },
        ],
      },
      nodeExecutions: [
        {
          id: "exec-1",
          templateNodeId: "node-1",
          status: "awaiting_human",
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
        },
        {
          id: "exec-pred",
          templateNodeId: "node-pred",
          status: "completed",
          result: "AI output here",
          decision: "no_decision",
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
        },
      ],
    });

    renderWithProviders(<DetailPanel run={run} nodeId="node-1" />);

    // With a predecessor execution available, the legacy section should appear
    expect(screen.getByText("Previous Step Output")).toBeInTheDocument();
  });

  it("renders the server's decision options, not every outgoing edge condition", () => {
    // The gate's `blocked` edge is not a decision a person can take: the server's
    // decision_options leaves it out and the client does not re-derive the list.
    const run = makeRun({
      graphSnapshot: {
        nodes: [
          {
            template_node_id: "node-1",
            label: "Roadmap Human Gate",
            executor_type: "human",
            is_entrypoint: false,
            decision_options: ["rejected", "approved"],
          },
        ],
        edges: [
          { template_edge_id: "edge-1", source_node_id: "node-1", target_node_id: "node-1", condition: "rejected" },
          { template_edge_id: "edge-2", source_node_id: "node-1", target_node_id: "node-1", condition: "approved" },
          { template_edge_id: "edge-3", source_node_id: "node-1", target_node_id: "node-1", condition: "blocked" },
        ],
      },
    });

    renderWithProviders(<DetailPanel run={run} nodeId="node-1" />);

    expect(screen.getByTestId("gate-approve-button")).toBeInTheDocument();
    expect(screen.getByTestId("gate-reject-button")).toBeInTheDocument();
    expect(screen.queryByText("blocked")).toBeNull();
  });

  it("renders Approve and Reject for a plain two-edge gate (regression)", () => {
    const run = makeRun({
      graphSnapshot: {
        nodes: [
          {
            template_node_id: "node-1",
            label: "Review Gate",
            executor_type: "human",
            is_entrypoint: false,
            decision_options: ["approved", "rejected"],
          },
        ],
        edges: [
          { template_edge_id: "edge-1", source_node_id: "node-1", target_node_id: "node-1", condition: "approved" },
          { template_edge_id: "edge-2", source_node_id: "node-1", target_node_id: "node-1", condition: "rejected" },
        ],
      },
    });

    renderWithProviders(<DetailPanel run={run} nodeId="node-1" />);

    expect(screen.getByTestId("gate-approve-button")).toBeInTheDocument();
    expect(screen.getByTestId("gate-reject-button")).toBeInTheDocument();
  });

  describe("a gate that is finalizing its approval", () => {
    function makeFinalizingRun(): RunResponse {
      const base = makeRun();
      return makeRun({
        graphSnapshot: {
          nodes: [
            {
              template_node_id: "node-1",
              label: "final_approval",
              executor_type: "human",
              is_entrypoint: false,
              decision_options: ["approved", "rejected"],
            },
          ],
          edges: [],
        },
        nodeExecutions: [{ ...base.nodeExecutions[0], status: "finalizing" }],
      });
    }

    it("renders the finalizing panel and no decision buttons", () => {
      renderWithProviders(<DetailPanel run={makeFinalizingRun()} nodeId="node-1" />);

      expect(screen.getByTestId("gate-finalizing")).toBeInTheDocument();
      expect(screen.getByTestId("detail-node-status")).toHaveTextContent("finalizing");
      expect(screen.queryByTestId("gate-approve-button")).not.toBeInTheDocument();
      expect(screen.queryByTestId("gate-reject-button")).not.toBeInTheDocument();
    });

    it("shows the round of the gate's latest stamp, not another gate's", () => {
      const stamp = (overrides: Partial<GateStampResponse>): GateStampResponse => ({
        id: "stamp-1",
        gateTemplateNodeId: "node-1",
        gateLabel: "final_approval",
        status: "finalizing",
        recheckRounds: 1,
        maxRecheckRounds: 2,
        voidReason: null,
        supersededByReviewer: false,
        parkedNodeExecutionId: null,
        createdAt: "2026-10-11T00:00:00Z",
        updatedAt: "2026-10-11T00:00:00Z",
        ...overrides,
      });
      mockGateStamps = [stamp({}), stamp({ id: "stamp-2", gateLabel: "other_gate", recheckRounds: 2 })];

      renderWithProviders(<DetailPanel run={makeFinalizingRun()} nodeId="node-1" />);

      expect(screen.getByTestId("gate-finalizing")).toHaveTextContent("Re-check round 1 of 2.");
    });
  });

  it("renders an Effort badge carrying the node's effort value", () => {
    const run = makeRun({
      graphSnapshot: {
        nodes: [
          {
            template_node_id: "node-1",
            label: "Implement",
            executor_type: "ai",
            is_entrypoint: false,
            effort: "xhigh",
          },
        ],
        edges: [],
      },
      nodeExecutions: [
        {
          id: "exec-1",
          templateNodeId: "node-1",
          status: "pending",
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
        },
      ],
    });

    renderWithProviders(<DetailPanel run={run} nodeId="node-1" />);

    expect(screen.getByText("Effort: xhigh")).toBeInTheDocument();
  });

  describe("Supervisor escalation gate", () => {
    function makeSupervisorRun(escalation?: RunResponse["nodeExecutions"][number]["escalation"]) {
      return makeRun({
        graphSnapshot: {
          nodes: [
            {
              template_node_id: "node-1",
              label: "Supervisor",
              executor_type: "human",
              is_entrypoint: false,
              decision_options: ["route:qa_review", "route:implement"],
            },
          ],
          edges: [],
        },
        nodeExecutions: [
          {
            id: "exec-1",
            templateNodeId: "node-1",
            status: "awaiting_human",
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
            escalation,
          },
        ],
      });
    }

    it("delegates to EscalationGatePanel for a route:* gate carrying escalation data", () => {
      const run = makeSupervisorRun({
        escalatorLabel: "Code Review",
        escalatorExecId: "escalator-exec-1",
        escalatorLoopGroup: "loop-a",
        category: "blocked_external",
        summary: "CI runner is wedged and cannot be reached.",
      });

      renderWithProviders(<DetailPanel run={run} nodeId="node-1" />);

      expect(screen.getByTestId("escalation-gate-panel")).toBeInTheDocument();
      expect(screen.getByText("Code Review")).toBeInTheDocument();
      expect(screen.getByText("CI runner is wedged and cannot be reached.")).toBeInTheDocument();
    });

    // Defensive coverage for a rolling deploy: an older API pod may omit `escalation`
    // from NodeExecutionResponse (it's an optional field precisely for that case — see
    // its doc comment in types.ts). The gate must still be routable even then — the
    // picker degrades gracefully rather than crashing or hiding.
    it("still renders a functional picker when the node execution carries no escalation data", () => {
      const run = makeSupervisorRun(undefined);

      renderWithProviders(<DetailPanel run={run} nodeId="node-1" />);

      expect(screen.getByTestId("escalation-gate-panel")).toBeInTheDocument();
      expect(screen.getByTestId("escalation-target-picker")).toBeInTheDocument();
      expect(screen.getByTestId("escalation-confirm-button")).toBeInTheDocument();
    });
  });

  it("does not render an Effort badge when the node has no effort override", () => {
    const run = makeRun({
      graphSnapshot: {
        nodes: [
          {
            template_node_id: "node-1",
            label: "Implement",
            executor_type: "ai",
            is_entrypoint: false,
          },
        ],
        edges: [],
      },
      nodeExecutions: [
        {
          id: "exec-1",
          templateNodeId: "node-1",
          status: "pending",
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
        },
      ],
    });

    renderWithProviders(<DetailPanel run={run} nodeId="node-1" />);

    expect(screen.queryByText(/^Effort: /)).not.toBeInTheDocument();
  });

  describe("a closed run's artifacts", () => {
    const artifacts = [
      { name: "report.md", size: 64, lastModified: "2026-01-01T00:00:00Z" },
    ];

    function makeClosedRun(artifactsExpiredAt: string | null): RunResponse {
      return makeRun({
        status: "completed",
        artifactsExpiredAt,
        graphSnapshot: {
          nodes: [
            { template_node_id: "node-1", label: "produce_files", executor_type: "script", is_entrypoint: true },
          ],
          edges: [],
        },
        nodeExecutions: [
          {
            id: "exec-1",
            templateNodeId: "node-1",
            status: "completed",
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
          },
        ],
      });
    }

    /** Reads the run from the `["runs", id]` cache entry, as the Run Monitor page does via `useRun`. */
    function PanelFromRunQuery({ runId }: { runId: string }) {
      const { data: run } = useQuery<RunResponse>({
        queryKey: ["runs", runId],
        queryFn: () => new Promise<RunResponse>(() => {}),
        staleTime: Infinity,
      });
      return run ? <DetailPanel run={run} nodeId="node-1" /> : null;
    }

    beforeEach(() => {
      vi.mocked(useArtifacts).mockReturnValue({
        data: artifacts,
        isLoading: false,
      } as ReturnType<typeof useArtifacts>);
    });

    it("lists the node's files while the run's artifacts are kept", () => {
      renderWithProviders(<DetailPanel run={makeClosedRun(null)} nodeId="node-1" />);

      expect(screen.getByText("report.md")).toBeInTheDocument();
      expect(screen.queryByTestId("artifacts-expired")).not.toBeInTheDocument();
      expect(useArtifacts).toHaveBeenCalledWith("run-1", "exec-1", true);
    });

    it("shows the expiry notice instead of the files once the run reports them expired", () => {
      renderWithProviders(
        <DetailPanel run={makeClosedRun("2026-11-20T12:00:00Z")} nodeId="node-1" />,
      );

      expect(screen.getByTestId("artifacts-expired")).toHaveTextContent(
        "Artifacts expired on Nov 20, 2026",
      );
      expect(screen.queryByText("report.md")).not.toBeInTheDocument();
      expect(useArtifacts).toHaveBeenCalledWith("run-1", "exec-1", false);
      expect(useArtifacts).not.toHaveBeenCalledWith("run-1", "exec-1", true);
    });

    it("switches an open panel to the notice when the refetched run carries the expiry", async () => {
      const { queryClient, wrapper } = createTestHookWrapper();
      queryClient.setQueryData(["runs", "run-1"], makeClosedRun(null));
      render(<PanelFromRunQuery runId="run-1" />, { wrapper });
      expect(screen.getByText("report.md")).toBeInTheDocument();

      await act(async () => {
        queryClient.setQueryData(["runs", "run-1"], makeClosedRun("2026-11-20T12:00:00Z"));
      });

      expect(await screen.findByTestId("artifacts-expired")).toHaveTextContent(
        "Artifacts expired on Nov 20, 2026",
      );
      expect(screen.queryByText("report.md")).not.toBeInTheDocument();
      expect(useArtifacts).toHaveBeenLastCalledWith("run-1", "exec-1", false);
    });
  });

  describe("plan gate", () => {
    const del = { taskId: "t1", title: "Old Task", reason: "not mentioned by the plan" };
    const blk = { taskId: "t2", title: "Kept", blockingType: "task" as const, blockingId: "x1", blockingTitle: "Outside" };
    const planRun = () => {
      const run = makeRun({
        graphSnapshot: {
          nodes: [
            { template_node_id: "plan", label: "plan", executor_type: "ai", is_entrypoint: true },
            { template_node_id: "supervisor", label: "supervisor", executor_type: "ai", is_entrypoint: false },
            { template_node_id: "approve_plan", label: "approve_plan", executor_type: "human", is_entrypoint: false, decision_options: ["approved", "redraft"] },
          ],
          edges: [
            { template_edge_id: "e1", source_node_id: "plan", target_node_id: "approve_plan", condition: "ready", kind: "forward" },
            { template_edge_id: "e2", source_node_id: "supervisor", target_node_id: "approve_plan", condition: null, kind: "re_route" },
          ],
        },
      });
      const base = run.nodeExecutions[0];
      run.nodeExecutions = [
        { ...base, id: "x-plan", templateNodeId: "plan", status: "completed", result: "the plan", decision: "ready", completedAt: "2026-01-01T00:01:00Z" },
        // Later than plan, and a decision that would raise a trigger banner if the re-route edge counted.
        { ...base, id: "x-sup", templateNodeId: "supervisor", status: "completed", result: "sup", decision: "need_human_decision:review_conflict", completedAt: "2026-01-01T00:02:00Z" },
        { ...base, id: "x-gate", templateNodeId: "approve_plan", status: "awaiting_human", storyTaskDeletions: [del], storyTaskBlockers: [blk] },
      ];
      return run;
    };

    it("passes the gate's deletions and lists only flow-edge predecessors", () => {
      renderWithProviders(<DetailPanel run={planRun()} nodeId="approve_plan" />);
      expect(screen.getByTestId("gate-story-task-deletions")).toBeInTheDocument();
      expect(screen.getByText("Previous Step Output")).toBeInTheDocument();
      expect(screen.queryByText("supervisor")).toBeNull();
      expect(screen.getByTestId("gate-story-task-blockers")).toHaveTextContent("Kept waits on task Outside");
      expect(screen.queryByText("Review conflict detected")).toBeNull();
    });

    it("refetches the run on roadmap events while the gate lists deletions", () => {
      const { wrapper, queryClient } = createTestHookWrapper();
      queryClient.setQueryData(["runs", "run-1"], {});
      render(<DetailPanel run={planRun()} nodeId="approve_plan" />, { wrapper });
      expect(useStompSubscription).toHaveBeenCalledWith("/topic/roadmap-items", expect.any(Function), expect.any(Function));
      const onMessage = vi.mocked(useStompSubscription).mock.lastCall![1];
      onMessage({ body: "{}" } as Parameters<typeof onMessage>[0]);
      expect(queryClient.getQueryState(["runs", "run-1"])?.isInvalidated).toBe(true);
    });

    it("subscribes to nothing for a gate without deletions", () => {
      renderWithProviders(<DetailPanel run={makeRun()} nodeId="node-1" />);
      expect(useStompSubscription).toHaveBeenCalledWith(null, expect.any(Function), expect.any(Function));
      expect(useStompSubscription).not.toHaveBeenCalledWith("/topic/roadmap-items", expect.any(Function), expect.any(Function));
    });
  });
});
