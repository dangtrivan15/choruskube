import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestHookWrapper, renderWithProviders } from "@/__tests__/test-utils";
import ApprovalsPage from "@/pages/ApprovalsPage";
import { MAX_GATE_FEEDBACK_LENGTH } from "@/lib/decisions";

vi.mock("@/hooks/usePendingGates", () => ({
  usePendingGates: vi.fn(),
  usePendingGatesCount: vi.fn().mockReturnValue({ data: { count: 0 } }),
  useSignalFromDashboard: vi.fn().mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  }),
}));

vi.mock("@/hooks/useStompSubscription", () => ({ useStompSubscription: vi.fn() }));

vi.mock("@/hooks/useRuns", () => ({
  useReviewHistory: vi.fn(() => ({ data: [], isLoading: false })),
}));

vi.mock("@/hooks/usePendingGatesSubscription", () => ({
  usePendingGatesSubscription: vi.fn(),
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
}));


vi.mock("@/components/runs/ArtifactList", () => ({
  default: ({ groups }: { runId: string; groups: unknown[] }) => (
    <div data-testid="artifact-list-mock">ArtifactList ({groups.length} groups)</div>
  ),
}));

import { useStompSubscription } from "@/hooks/useStompSubscription";
import { usePendingGates } from "@/hooks/usePendingGates";
import { useArtifacts } from "@/hooks/useArtifacts";

const mockUsePendingGates = usePendingGates as ReturnType<typeof vi.fn>;
const mockUseArtifacts = useArtifacts as ReturnType<typeof vi.fn>;

describe("ApprovalsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows loading skeletons when loading", () => {
    mockUsePendingGates.mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
    });

    renderWithProviders(<ApprovalsPage />);

    expect(screen.getByText("Approvals")).toBeInTheDocument();
  });

  it("shows error message on fetch error", () => {
    mockUsePendingGates.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
    });

    renderWithProviders(<ApprovalsPage />);

    expect(screen.getByText(/Failed to load pending approvals/)).toBeInTheDocument();
  });

  it("shows empty state when no pending gates", () => {
    mockUsePendingGates.mockReturnValue({
      data: { content: [], totalElements: 0, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: true },
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<ApprovalsPage />);

    expect(screen.getByText("No pending approvals")).toBeInTheDocument();
    expect(screen.getByText(/All human gates have been resolved/)).toBeInTheDocument();
  });

  it("renders gate cards when there are pending gates", () => {
    mockUsePendingGates.mockReturnValue({
      data: { content: [
        {
          nodeExecutionId: "exec-1",
          runId: "run-1",
          runStatus: "awaiting_human",
          runName: "Code Review Workflow",
          nodeLabel: "Human Review",
          iteration: 1,
          timeoutSeconds: 3600,
          waitingSince: new Date(Date.now() - 300_000).toISOString(),
          status: "awaiting_human",
          predecessorOutputs: [
            {
              templateNodeId: "node-pred-1",
              label: "AI Code Gen",
              result: "Generated some code",
              artifactRefs: "{}",
              nodeExecutionId: "pred-exec-1",
            },
          ],
        },
      ], totalElements: 1, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: false },
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<ApprovalsPage />);

    expect(screen.getByText("Human Review")).toBeInTheDocument();
    expect(screen.getByText("Code Review Workflow")).toBeInTheDocument();
    expect(screen.getByText("Iteration 1")).toBeInTheDocument();
    expect(screen.getByText("View Run")).toBeInTheDocument();
    expect(screen.getByText("Approve")).toBeInTheDocument();
    expect(screen.getByText("Reject")).toBeInTheDocument();
  });

  it("renders multiple gate cards", () => {
    mockUsePendingGates.mockReturnValue({
      data: { content: [
        {
          nodeExecutionId: "exec-1",
          runId: "run-1",
          runStatus: "awaiting_human",
          runName: "Workflow A",
          nodeLabel: "Gate 1",
          iteration: 1,
          timeoutSeconds: null,
          waitingSince: null,
          status: "awaiting_human",
          predecessorOutputs: [],
        },
        {
          nodeExecutionId: "exec-2",
          runId: "run-2",
          runStatus: "running",
          runName: "Workflow B",
          nodeLabel: "Gate 2",
          iteration: 2,
          timeoutSeconds: null,
          waitingSince: null,
          status: "awaiting_human",
          predecessorOutputs: [],
        },
      ], totalElements: 2, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: false },
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<ApprovalsPage />);

    expect(screen.getByText("Gate 1")).toBeInTheDocument();
    expect(screen.getByText("Gate 2")).toBeInTheDocument();
    expect(screen.getByText("2 pending")).toBeInTheDocument();
  });

  it("renders predecessor outputs with markdown formatting when expanded", async () => {
    const user = userEvent.setup();
    mockUsePendingGates.mockReturnValue({
      data: { content: [
        {
          nodeExecutionId: "exec-1",
          runId: "run-1",
          runStatus: "awaiting_human",
          runName: "Review Workflow",
          nodeLabel: "Human Review",
          iteration: 1,
          timeoutSeconds: null,
          waitingSince: null,
          status: "awaiting_human",
          predecessorOutputs: [
            {
              templateNodeId: "node-1",
              label: "AI Node",
              result: "## Analysis\n\nFound **3 issues**.",
              artifactRefs: "{}",
              nodeExecutionId: "pred-exec-2",
            },
          ],
        },
      ], totalElements: 1, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: false },
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<ApprovalsPage />);

    // Expand the predecessor outputs
    await user.click(screen.getByText(/Previous Step Output/));

    expect(screen.getByText("Analysis").tagName).toBe("H2");
    expect(screen.getByText("3 issues").tagName).toBe("STRONG");
  });

  it("renders artifact browser for predecessor with nodeExecutionId", async () => {
    const user = userEvent.setup();
    mockUseArtifacts.mockReturnValue({
      data: [
        { name: "spec.md", size: 1024, lastModified: "2026-04-01T00:00:00Z" },
        { name: "diff.patch", size: 512, lastModified: "2026-04-01T00:00:00Z" },
      ],
      isLoading: false,
    });

    mockUsePendingGates.mockReturnValue({
      data: { content: [
        {
          nodeExecutionId: "exec-1",
          runId: "run-1",
          runStatus: "awaiting_human",
          runName: "Review Workflow",
          nodeLabel: "Human Review",
          iteration: 1,
          timeoutSeconds: null,
          waitingSince: null,
          status: "awaiting_human",
          predecessorOutputs: [
            {
              templateNodeId: "node-1",
              label: "AI Node",
              result: "Some output",
              artifactRefs: "{}",
              nodeExecutionId: "pred-exec-1",
            },
          ],
        },
      ], totalElements: 1, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: false },
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<ApprovalsPage />);

    // Expand the predecessor outputs
    await user.click(screen.getByText(/Previous Step Output/));

    // Artifact browser should be visible with artifacts
    expect(screen.getByText("Artifacts")).toBeInTheDocument();
    expect(screen.getByText("spec.md")).toBeInTheDocument();
    expect(screen.getByText("diff.patch")).toBeInTheDocument();
  });

  it("does not render artifact browser when nodeExecutionId is null", async () => {
    const user = userEvent.setup();
    mockUseArtifacts.mockReturnValue({
      data: [],
      isLoading: false,
    });

    mockUsePendingGates.mockReturnValue({
      data: { content: [
        {
          nodeExecutionId: "exec-1",
          runId: "run-1",
          runStatus: "awaiting_human",
          runName: "Review Workflow",
          nodeLabel: "Human Review",
          iteration: 1,
          timeoutSeconds: null,
          waitingSince: null,
          status: "awaiting_human",
          predecessorOutputs: [
            {
              templateNodeId: "node-1",
              label: "AI Node",
              result: "Some output",
              artifactRefs: "{}",
              nodeExecutionId: null,
            },
          ],
        },
      ], totalElements: 1, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: false },
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<ApprovalsPage />);

    // Expand the predecessor outputs
    await user.click(screen.getByText(/Previous Step Output/));

    // Artifact browser should NOT be rendered since nodeExecutionId is null
    expect(screen.queryByText("Artifacts")).not.toBeInTheDocument();
  });

  it("renders FileUploadZone in each GateCard", () => {
    mockUsePendingGates.mockReturnValue({
      data: { content: [
        {
          nodeExecutionId: "exec-1",
          runId: "run-1",
          runStatus: "awaiting_human",
          runName: "Workflow A",
          nodeLabel: "Gate 1",
          iteration: 1,
          timeoutSeconds: null,
          waitingSince: null,
          status: "awaiting_human",
          predecessorOutputs: [],
        },
      ], totalElements: 1, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: false },
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<ApprovalsPage />);

    expect(screen.getByTestId("file-upload-zone")).toBeInTheDocument();
    expect(screen.getByText("Attach files — drag & drop or click to browse")).toBeInTheDocument();
  });

  it("gate with requiredArtifacts shows ArtifactList section", () => {
    mockUsePendingGates.mockReturnValue({
      data: { content: [
        {
          nodeExecutionId: "exec-1",
          runId: "run-1",
          runStatus: "awaiting_human",
          runName: "Artifact Workflow",
          nodeLabel: "Human Review",
          iteration: 1,
          timeoutSeconds: null,
          waitingSince: null,
          status: "awaiting_human",
          predecessorOutputs: [],
          requiredArtifacts: [
            { nodeExecutionId: "exec-pred-1", nodeLabel: "Planning Node", artifacts: [{ name: "plan.md", description: null }] },
          ],
        },
      ], totalElements: 1, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: false },
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<ApprovalsPage />);

    expect(screen.getByTestId("artifact-list-mock")).toBeInTheDocument();
    expect(screen.getByText("ArtifactList (1 groups)")).toBeInTheDocument();
  });

  it("gate with requiredArtifacts: null does NOT render ArtifactList", () => {
    mockUsePendingGates.mockReturnValue({
      data: { content: [
        {
          nodeExecutionId: "exec-1",
          runId: "run-1",
          runStatus: "awaiting_human",
          runName: "Legacy Workflow",
          nodeLabel: "Human Review",
          iteration: 1,
          timeoutSeconds: null,
          waitingSince: null,
          status: "awaiting_human",
          predecessorOutputs: [],
          requiredArtifacts: null,
        },
      ], totalElements: 1, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: false },
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<ApprovalsPage />);

    expect(screen.queryByTestId("artifact-list-mock")).not.toBeInTheDocument();
  });

  it("legacy gate: ArtifactBrowser still rendered per predecessor when requiredArtifacts is null", async () => {
    const user = userEvent.setup();
    mockUseArtifacts.mockReturnValue({
      data: [{ name: "file.txt", size: 100, lastModified: "2026-01-01T00:00:00Z" }],
      isLoading: false,
    });
    mockUsePendingGates.mockReturnValue({
      data: { content: [
        {
          nodeExecutionId: "exec-1",
          runId: "run-1",
          runStatus: "awaiting_human",
          runName: "Legacy Workflow",
          nodeLabel: "Human Review",
          iteration: 1,
          timeoutSeconds: null,
          waitingSince: null,
          status: "awaiting_human",
          predecessorOutputs: [
            {
              templateNodeId: "node-1",
              label: "AI Node",
              result: "Some output",
              artifactRefs: "{}",
              nodeExecutionId: "pred-exec-1",
            },
          ],
          requiredArtifacts: null,
        },
      ], totalElements: 1, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: false },
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<ApprovalsPage />);

    await user.click(screen.getByText(/Previous Step Output/));

    // ArtifactBrowser should be rendered because requiredArtifacts is null
    expect(screen.getByTestId("artifact-browser")).toBeInTheDocument();
    expect(screen.queryByTestId("artifact-list-mock")).not.toBeInTheDocument();
  });

  it("gate with requiredArtifacts does NOT show per-predecessor ArtifactBrowser", async () => {
    const user = userEvent.setup();
    mockUsePendingGates.mockReturnValue({
      data: { content: [
        {
          nodeExecutionId: "exec-1",
          runId: "run-1",
          runStatus: "awaiting_human",
          runName: "Artifact Workflow",
          nodeLabel: "Human Review",
          iteration: 1,
          timeoutSeconds: null,
          waitingSince: null,
          status: "awaiting_human",
          predecessorOutputs: [
            {
              templateNodeId: "node-1",
              label: "AI Node",
              result: "Some output",
              artifactRefs: "{}",
              nodeExecutionId: "pred-exec-1",
            },
          ],
          requiredArtifacts: [
            { nodeExecutionId: "exec-pred-1", nodeLabel: "AI Node", artifacts: [] },
          ],
        },
      ], totalElements: 1, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: false },
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<ApprovalsPage />);

    await user.click(screen.getByText(/Previous Step Output/));

    // ArtifactBrowser should NOT appear because requiredArtifacts is non-null
    expect(screen.queryByTestId("artifact-browser")).not.toBeInTheDocument();
    // ArtifactList mock should appear
    expect(screen.getByTestId("artifact-list-mock")).toBeInTheDocument();
  });

  it("sends a fresh click key with each click", async () => {
    const mockMutate = vi.fn();
    const { useSignalFromDashboard } = await import("@/hooks/usePendingGates");
    (useSignalFromDashboard as ReturnType<typeof vi.fn>).mockReturnValue({
      mutate: mockMutate,
      isPending: false,
    });

    mockUsePendingGates.mockReturnValue({
      data: { content: [
        {
          nodeExecutionId: "exec-1",
          runId: "run-1",
          runStatus: "awaiting_human",
          runName: "Workflow A",
          nodeLabel: "Gate 1",
          iteration: 1,
          timeoutSeconds: null,
          waitingSince: null,
          status: "awaiting_human",
          predecessorOutputs: [],
        },
      ], totalElements: 1, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: false },
      isLoading: false,
      isError: false,
    });

    const user = userEvent.setup();
    renderWithProviders(<ApprovalsPage />);

    await user.click(screen.getByTestId("gate-card-approve-button"));
    await user.click(screen.getByTestId("gate-card-approve-button"));

    expect(mockMutate).toHaveBeenCalledTimes(2);
    const [first, second] = mockMutate.mock.calls.map(([vars]) => vars.clickKey);
    expect(first).toEqual(expect.any(String));
    expect(second).toEqual(expect.any(String));
    expect(second).not.toBe(first);
  });

  it("passes selected files to useSignalFromDashboard mutation", async () => {
    const mockMutate = vi.fn();
    const { useSignalFromDashboard } = await import("@/hooks/usePendingGates");
    (useSignalFromDashboard as ReturnType<typeof vi.fn>).mockReturnValue({
      mutate: mockMutate,
      isPending: false,
    });

    mockUsePendingGates.mockReturnValue({
      data: { content: [
        {
          nodeExecutionId: "exec-1",
          runId: "run-1",
          runStatus: "awaiting_human",
          runName: "Workflow A",
          nodeLabel: "Gate 1",
          iteration: 1,
          timeoutSeconds: null,
          waitingSince: null,
          status: "awaiting_human",
          predecessorOutputs: [],
        },
      ], totalElements: 1, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: false },
      isLoading: false,
      isError: false,
    });

    const user = userEvent.setup();
    renderWithProviders(<ApprovalsPage />);

    const file = new File(["data"], "report.pdf", { type: "application/pdf" });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(fileInput, file);

    await user.click(screen.getByTestId("gate-card-approve-button"));

    expect(mockMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: "run-1",
        nodeExecId: "exec-1",
        decision: "approved",
        files: [file],
      }),
      expect.objectContaining({ onSuccess: expect.any(Function) })
    );
  });

  describe("roadmap candidate breakdown", () => {
    const candidateBreakdown = {
      milestones: [],
      epics: [
        {
          title: "Add dark mode",
          description: "Support a dark theme",
          motivation: "Users asked for it",
          repos: ["repo-a"],
          priority: "High",
          stories: [
            {
              title: "Theme toggle",
              description: "Add a toggle",
              tasks: [{ title: "Build toggle", description: "New component" }],
            },
          ],
        },
      ],
      dependencies: [],
    };

    function renderWithBreakdownGate(breakdown: unknown) {
      mockUsePendingGates.mockReturnValue({
        data: {
          content: [
            {
              nodeExecutionId: "exec-1",
              runId: "run-1",
              runStatus: "awaiting_human",
              runName: "Roadmap Provisioner Run",
              nodeLabel: "review_candidates",
              iteration: 1,
              timeoutSeconds: null,
              waitingSince: null,
              status: "awaiting_human",
              predecessorOutputs: [],
              candidateBreakdown: breakdown,
            },
          ],
          totalElements: 1, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: false,
        },
        isLoading: false,
        isError: false,
      });
      renderWithProviders(<ApprovalsPage />);
    }

    it("renders the editable breakdown when gate.candidateBreakdown is present", () => {
      renderWithBreakdownGate(candidateBreakdown);

      expect(screen.getByTestId("roadmap-candidate-breakdown")).toBeInTheDocument();
      expect(screen.getByDisplayValue("Add dark mode")).toBeInTheDocument();
    });

    it("does not render the breakdown when gate.candidateBreakdown is null", () => {
      renderWithBreakdownGate(null);

      expect(screen.queryByTestId("roadmap-candidate-breakdown")).not.toBeInTheDocument();
    });

    it("includes editedCandidates in the mutate payload on Approve, reflecting edits", async () => {
      const mockMutate = vi.fn();
      const { useSignalFromDashboard } = await import("@/hooks/usePendingGates");
      (useSignalFromDashboard as ReturnType<typeof vi.fn>).mockReturnValue({
        mutate: mockMutate,
        isPending: false,
      });

      const user = userEvent.setup();
      renderWithBreakdownGate(candidateBreakdown);

      const titleInput = screen.getByDisplayValue("Add dark mode");
      await user.clear(titleInput);
      await user.type(titleInput, "Add dark and light mode");

      await user.click(screen.getByTestId("gate-card-approve-button"));

      expect(mockMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          runId: "run-1",
          nodeExecId: "exec-1",
          decision: "approved",
          editedCandidates: expect.objectContaining({
            epics: [expect.objectContaining({ title: "Add dark and light mode" })],
          }),
        }),
        expect.objectContaining({ onSuccess: expect.any(Function) })
      );
    });

    it("does not include editedCandidates in the mutate payload when candidateBreakdown was null", async () => {
      const mockMutate = vi.fn();
      const { useSignalFromDashboard } = await import("@/hooks/usePendingGates");
      (useSignalFromDashboard as ReturnType<typeof vi.fn>).mockReturnValue({
        mutate: mockMutate,
        isPending: false,
      });

      const user = userEvent.setup();
      renderWithBreakdownGate(null);

      await user.click(screen.getByTestId("gate-card-approve-button"));

      const [payload] = mockMutate.mock.calls[0];
      expect(Object.prototype.hasOwnProperty.call(payload, "editedCandidates")).toBe(false);
    });
  });

  describe("Supervisor escalation gate from approvals dashboard", () => {
    function renderWithEscalationGate(overrides: Record<string, unknown> = {}) {
      mockUsePendingGates.mockReturnValue({
        data: {
          content: [
            {
              nodeExecutionId: "exec-esc-1",
              runId: "run-esc-1",
              runStatus: "awaiting_human",
              runName: "Feature Dev Run",
              nodeLabel: "Supervisor",
              iteration: 1,
              timeoutSeconds: null,
              waitingSince: null,
              status: "awaiting_human",
              predecessorOutputs: [],
              decisionOptions: ["route:qa_review", "route:implement"],
              escalation: {
                escalatorLabel: "Code Review",
                escalatorExecId: "escalator-exec-1",
                escalatorLoopGroup: "loop-a",
                category: "blocked_external",
                summary: "CI runner is wedged and cannot be reached.",
              },
              ...overrides,
            },
          ],
          totalElements: 1, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: false,
        },
        isLoading: false,
        isError: false,
      });
      renderWithProviders(<ApprovalsPage />);
    }

    it("delegates to EscalationGatePanel instead of DecisionButtons", () => {
      renderWithEscalationGate();

      expect(screen.getByTestId("escalation-gate-panel")).toBeInTheDocument();
      expect(screen.queryByTestId("gate-card-approve-button")).not.toBeInTheDocument();
    });

    it("renders the escalator context from gate.escalation", () => {
      renderWithEscalationGate();

      expect(screen.getByText("Code Review")).toBeInTheDocument();
      expect(screen.getByText("CI runner is wedged and cannot be reached.")).toBeInTheDocument();
    });

    // Regression coverage: ArtifactResolutionService synthesises exactly one required-artifact
    // group for every Supervisor gate — the escalating node's escalation.md, flagged required.
    // GateCard already threads `gate.requiredArtifacts` into the ordinary-gate ArtifactList; it
    // must also thread it into EscalationGatePanel, not drop it on the floor.
    it("threads gate.requiredArtifacts into EscalationGatePanel (the escalator's required escalation.md)", () => {
      renderWithEscalationGate({
        requiredArtifacts: [
          {
            nodeExecutionId: "escalator-exec-1",
            nodeLabel: "Code Review",
            artifacts: [
              { name: "escalation.md", description: "Why this run was escalated to the Supervisor", required: true },
            ],
          },
        ],
      });

      expect(screen.getByTestId("artifact-list-mock")).toBeInTheDocument();
      expect(screen.getByText("ArtifactList (1 groups)")).toBeInTheDocument();
    });

    it("submits the chosen route: decision with human_guidance.md attached", async () => {
      const mockMutate = vi.fn();
      const { useSignalFromDashboard } = await import("@/hooks/usePendingGates");
      (useSignalFromDashboard as ReturnType<typeof vi.fn>).mockReturnValue({
        mutate: mockMutate,
        isPending: false,
      });

      const user = userEvent.setup();
      renderWithEscalationGate();

      await user.type(screen.getByTestId("escalation-guidance-input"), "Route to QA");
      await user.click(screen.getByTestId("escalation-target-picker"));
      await user.click(screen.getByTestId("escalation-target-option-qa_review"));
      await user.click(screen.getByTestId("escalation-confirm-button"));

      expect(mockMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          runId: "run-esc-1",
          nodeExecId: "exec-esc-1",
          decision: "route:qa_review",
          files: expect.arrayContaining([
            expect.objectContaining({ name: "human_guidance.md" }),
          ]),
        }),
        expect.objectContaining({ onSuccess: expect.any(Function) })
      );
    });
  });

  describe("v23 spec gate from approvals dashboard (regression: 500 on Reject)", () => {
    function renderWithV23Gate() {
      mockUsePendingGates.mockReturnValue({
        data: {
          content: [
            {
              nodeExecutionId: "exec-v23",
              runId: "run-v23",
              runStatus: "awaiting_human",
              runName: "Spec Approval Run",
              nodeLabel: "approve_spec_and_plan",
              iteration: 1,
              timeoutSeconds: null,
              waitingSince: null,
              status: "awaiting_human",
              predecessorOutputs: [],
              decisionOptions: ["approved", "rereview", "redraft"],
            },
          ],
          totalElements: 1, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: false,
        },
        isLoading: false,
        isError: false,
      });
      renderWithProviders(<ApprovalsPage />);
    }

    it("renders Approve / Re-review / Redraft buttons (no Reject) for v23 spec gates", () => {
      renderWithV23Gate();
      expect(screen.getByTestId("gate-card-approve-button")).toBeInTheDocument();
      expect(screen.getByTestId("gate-card-rereview-button")).toBeInTheDocument();
      expect(screen.getByTestId("gate-card-redraft-button")).toBeInTheDocument();
      expect(screen.queryByTestId("gate-card-reject-button")).not.toBeInTheDocument();
    });

    it("submits 'rereview' with human_guidance.md when Re-review is clicked", async () => {
      const mockMutate = vi.fn();
      const { useSignalFromDashboard } = await import("@/hooks/usePendingGates");
      (useSignalFromDashboard as ReturnType<typeof vi.fn>).mockReturnValue({
        mutate: mockMutate,
        isPending: false,
      });
      renderWithV23Gate();

      const user = userEvent.setup();
      await user.type(
        screen.getByPlaceholderText("Provide feedback for the AI agent..."),
        "Tighten"
      );
      await user.click(screen.getByTestId("gate-card-rereview-button"));

      expect(mockMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          decision: "rereview",
          files: expect.arrayContaining([
            expect.objectContaining({ name: "human_guidance.md" }),
          ]),
        }),
        expect.any(Object)
      );
    });

    it("caps the gate card's feedback box at MAX_GATE_FEEDBACK_LENGTH", async () => {
      renderWithV23Gate();

      const textarea = screen.getByTestId("gate-card-feedback") as HTMLTextAreaElement;
      expect(textarea).toHaveAttribute("maxLength", String(MAX_GATE_FEEDBACK_LENGTH));

      const user = userEvent.setup();
      // Paste one character past the cap rather than typing 20001 keystrokes.
      await user.click(textarea);
      await user.paste("a".repeat(MAX_GATE_FEEDBACK_LENGTH + 1));
      expect(textarea.value).toHaveLength(MAX_GATE_FEEDBACK_LENGTH);
    });
  });

  it("shows a gate's deletions and blockers on its card", () => {
    mockUsePendingGates.mockReturnValue({
      data: { content: [
        {
          nodeExecutionId: "exec-1",
          runId: "run-1",
          runStatus: "awaiting_human",
          runName: "Story run",
          nodeLabel: "approve_plan",
          iteration: 1,
          timeoutSeconds: null,
          waitingSince: null,
          status: "awaiting_human",
          predecessorOutputs: [],
          storyTaskDeletions: [{ taskId: "t1", title: "Old Task", reason: "not mentioned by the plan" }],
          storyTaskBlockers: [
            { taskId: "t2", title: "Kept", blockingType: "task", blockingId: "x", blockingTitle: "Other" },
          ],
        },
      ], totalElements: 1, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: false },
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<ApprovalsPage />);

    const card = screen.getByTestId("gate-card");
    expect(within(card).getByTestId("gate-story-task-deletions")).toBeInTheDocument();
    expect(within(card).getByTestId("gate-story-task-blockers")).toBeInTheDocument();
  });

  const gateRow = {
    nodeExecutionId: "exec-1",
    runId: "run-1",
    runStatus: "awaiting_human",
    runName: "Story run",
    nodeLabel: "approve_plan",
    iteration: 1,
    timeoutSeconds: null,
    waitingSince: null,
    status: "awaiting_human",
    predecessorOutputs: [
      { templateNodeId: "p", label: "Plan", result: "r", artifactRefs: "{}", nodeExecutionId: "px" },
    ],
  };
  const pageOf = (content: unknown[]) => ({
    data: { content, totalElements: content.length, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: false },
    isLoading: false,
    isError: false,
  });

  it("orders a card's deletions, then blockers, then predecessor outputs", () => {
    mockUsePendingGates.mockReturnValue(
      pageOf([
        {
          ...gateRow,
          storyTaskDeletions: [{ taskId: "t1", title: "Old Task", reason: "gone" }],
          storyTaskBlockers: [{ taskId: "t2", title: "Kept", blockingType: "task", blockingId: "x", blockingTitle: "Other" }],
        },
      ])
    );
    renderWithProviders(<ApprovalsPage />);
    const dels = screen.getByTestId("gate-story-task-deletions");
    const blks = screen.getByTestId("gate-story-task-blockers");
    const outputs = screen.getByText(/Previous Step Output/);
    const follows = (a: HTMLElement, b: HTMLElement) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(dels, blks)).toBe(true);
    expect(follows(blks, outputs)).toBe(true);
  });

  it("asks before an approval deletes a Task other work waits on, then sends the waits it showed", async () => {
    const mockMutate = vi.fn();
    const { useSignalFromDashboard } = await import("@/hooks/usePendingGates");
    (useSignalFromDashboard as ReturnType<typeof vi.fn>).mockReturnValue({ mutate: mockMutate, isPending: false });
    mockUsePendingGates.mockReturnValue(
      pageOf([
        {
          ...gateRow,
          storyTaskDeletions: [
            {
              taskId: "t1",
              title: "Old Task",
              reason: "gone",
              waiting: [
                { dependencyId: "dep-1", type: "story", id: "s2", title: "Other Story", parentType: "epic", parentId: "e1", parentTitle: "Epic" },
              ],
            },
          ],
          storyTaskBlockers: [],
        },
      ])
    );
    const user = userEvent.setup();
    renderWithProviders(<ApprovalsPage />);

    await user.click(screen.getByTestId("gate-card-approve-button"));
    expect(mockMutate).not.toHaveBeenCalled();
    expect(screen.getByTestId("gate-card-outside-waits-dialog")).toHaveTextContent("Story 'Other Story' in Epic 'Epic'");

    await user.click(screen.getByTestId("gate-card-outside-waits-confirm"));
    expect(mockMutate).toHaveBeenCalledWith(
      expect.objectContaining({ runId: "run-1", decision: "approved", confirmedWaits: ["dep-1"] }),
      expect.anything()
    );
  });

  it("refetches the pending gates on roadmap events while a shown gate lists deletions", () => {
    mockUsePendingGates.mockReturnValue(pageOf([{ ...gateRow, storyTaskDeletions: [] }]));
    const { wrapper, queryClient } = createTestHookWrapper();
    queryClient.setQueryData(["pending-gates", {}], {});
    render(<ApprovalsPage />, { wrapper });
    expect(useStompSubscription).toHaveBeenCalledWith("/topic/roadmap-items", expect.any(Function));
    const onMessage = vi.mocked(useStompSubscription).mock.lastCall![1];
    onMessage({ body: "{}" } as Parameters<typeof onMessage>[0]);
    expect(queryClient.getQueryState(["pending-gates", {}])?.isInvalidated).toBe(true);
  });

  it("subscribes to nothing while no shown gate lists deletions", () => {
    mockUsePendingGates.mockReturnValue(pageOf([gateRow]));
    renderWithProviders(<ApprovalsPage />);
    expect(useStompSubscription).toHaveBeenCalledWith(null, expect.any(Function));
    expect(useStompSubscription).not.toHaveBeenCalledWith("/topic/roadmap-items", expect.any(Function));
  });
});
