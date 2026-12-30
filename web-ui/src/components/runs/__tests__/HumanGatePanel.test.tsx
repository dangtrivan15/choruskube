import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import HumanGatePanel from "../HumanGatePanel";
import { MAX_GATE_FEEDBACK_LENGTH } from "@/lib/decisions";
import type { GateStampResponse } from "@/lib/types";

const mockMutate = vi.fn();
let mockGateStamps: GateStampResponse[] = [];

vi.mock("@/hooks/useRuns", () => ({
  useSignalNode: vi.fn(() => ({
    mutate: mockMutate,
    isPending: false,
  })),
  useReviewHistory: vi.fn(() => ({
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

vi.mock("../ArchitectureChanges", () => ({
  default: ({ groups }: { runId: string; groups: unknown[] | null }) => (
    <div data-testid="architecture-changes-mock">ArchitectureChanges ({groups?.length ?? "no"} groups)</div>
  ),
}));


describe("HumanGatePanel", () => {
  const defaultProps = {
    runId: "run-1",
    nodeExecId: "exec-1",
    loopGroup: "group-1",
    nodeLabel: "Review Node",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGateStamps = [];
  });

  it("renders no header of its own", () => {
    renderWithProviders(<HumanGatePanel {...defaultProps} />);

    expect(screen.queryByText("Review Node")).not.toBeInTheDocument();
    expect(screen.queryByText(/Iteration/)).not.toBeInTheDocument();
    expect(screen.queryByText("Awaiting Review")).not.toBeInTheDocument();
    expect(screen.queryAllByRole("heading", { level: 3, name: "Review Node" })).toHaveLength(0);
  });

  it("draws no separator between its sections", () => {
    const { container } = renderWithProviders(<HumanGatePanel {...defaultProps} />);
    expect(container.querySelector("[data-slot=separator]")).toBeNull();
  });

  it("renders Approve and Reject buttons", () => {
    renderWithProviders(<HumanGatePanel {...defaultProps} />);

    expect(screen.getByText("Approve")).toBeInTheDocument();
    expect(screen.getByText("Reject")).toBeInTheDocument();
  });

  it("renders feedback textarea", () => {
    renderWithProviders(<HumanGatePanel {...defaultProps} />);

    expect(screen.getByPlaceholderText("Provide feedback for the AI agent...")).toBeInTheDocument();
  });

  it("calls signalNode.mutate with 'approved' when Approve is clicked", async () => {
    const user = userEvent.setup();
    renderWithProviders(<HumanGatePanel {...defaultProps} />);

    await user.click(screen.getByText("Approve"));

    expect(mockMutate).toHaveBeenCalledWith(
      { nodeExecId: "exec-1", decision: "approved", feedback: "", files: [], clickKey: expect.any(String) },
      expect.objectContaining({ onSuccess: expect.any(Function) })
    );
  });

  it("sends a fresh click key with each click", async () => {
    const user = userEvent.setup();
    renderWithProviders(<HumanGatePanel {...defaultProps} />);

    await user.click(screen.getByText("Approve"));
    await user.click(screen.getByText("Approve"));

    expect(mockMutate).toHaveBeenCalledTimes(2);
    const [first, second] = mockMutate.mock.calls.map(([vars]) => vars.clickKey);
    expect(first).toEqual(expect.any(String));
    expect(second).toEqual(expect.any(String));
    expect(second).not.toBe(first);
  });

  it("calls signalNode.mutate with 'rejected' and feedback when Reject is clicked", async () => {
    const user = userEvent.setup();
    renderWithProviders(<HumanGatePanel {...defaultProps} />);

    const textarea = screen.getByPlaceholderText("Provide feedback for the AI agent...");
    await user.type(textarea, "Needs more detail");
    await user.click(screen.getByText("Reject"));

    expect(mockMutate).toHaveBeenCalledWith(
      { nodeExecId: "exec-1", decision: "rejected", feedback: "Needs more detail", files: [], clickKey: expect.any(String) },
      expect.objectContaining({ onSuccess: expect.any(Function) })
    );
  });

  it("disables Reject button when feedback is empty", () => {
    renderWithProviders(<HumanGatePanel {...defaultProps} />);

    expect(screen.getByText("Reject").closest("button")).toBeDisabled();
    expect(screen.getByTestId("gate-feedback-hint")).toHaveTextContent("Add feedback to enable Reject.");
  });

  it("keeps Reject disabled while the feedback is only whitespace", async () => {
    const user = userEvent.setup();
    renderWithProviders(<HumanGatePanel {...defaultProps} />);

    await user.type(screen.getByTestId("gate-feedback-input"), "   ");

    expect(screen.getByText("Reject").closest("button")).toBeDisabled();
    expect(screen.getByTestId("gate-feedback-hint")).toBeInTheDocument();
  });

  it("enables Reject button when feedback is provided", async () => {
    const user = userEvent.setup();
    renderWithProviders(<HumanGatePanel {...defaultProps} />);

    const textarea = screen.getByPlaceholderText("Provide feedback for the AI agent...");
    await user.type(textarea, "feedback text");

    expect(screen.getByText("Reject").closest("button")).not.toBeDisabled();
    expect(screen.queryByTestId("gate-feedback-hint")).not.toBeInTheDocument();
  });

  it("renders predecessor outputs when provided", () => {
    const props = {
      ...defaultProps,
      predecessorOutputs: [
        { nodeLabel: "Previous Node", result: "some output data", execId: "pred-exec-1" },
      ],
    };
    renderWithProviders(<HumanGatePanel {...props} />);

    expect(screen.getByText("Previous Step Output")).toBeInTheDocument();
    expect(screen.getByText("some output data")).toBeInTheDocument();
  });

  it("shows 'No output available' when predecessor result is null", () => {
    const props = {
      ...defaultProps,
      predecessorOutputs: [
        { nodeLabel: "Previous Node", result: null, execId: null },
      ],
    };
    renderWithProviders(<HumanGatePanel {...props} />);

    expect(screen.getByText("No output available")).toBeInTheDocument();
  });

  it("renders predecessor markdown output with formatting", () => {
    const props = {
      ...defaultProps,
      predecessorOutputs: [
        { nodeLabel: "AI Node", result: "## Summary\n\nThis is **bold** output.", execId: "pred-exec-1" },
      ],
    };
    renderWithProviders(<HumanGatePanel {...props} />);

    // Markdown in the panel starts at h4, so its `##` is an h5.
    expect(screen.getByText("Summary").tagName).toBe("H5");
    expect(screen.getByText("bold").tagName).toBe("STRONG");
  });

  it("shows Raw/Rendered toggle for predecessor output", async () => {
    const user = userEvent.setup();
    const props = {
      ...defaultProps,
      predecessorOutputs: [
        { nodeLabel: "AI Node", result: "**formatted**", execId: "pred-exec-1" },
      ],
    };
    renderWithProviders(<HumanGatePanel {...props} />);

    expect(screen.getByText("Raw")).toBeInTheDocument();

    await user.click(screen.getByText("Raw"));
    expect(screen.getByText("Rendered")).toBeInTheDocument();
    expect(screen.getByText("**formatted**")).toBeInTheDocument();
  });

  it("shows chat transcript when nodeResult is provided", () => {
    renderWithProviders(
      <HumanGatePanel
        {...defaultProps}
        nodeResult={"**Human:** Hello\n\n**AI:** Hi there"}
      />
    );

    expect(screen.getByText("Chat Transcript")).toBeInTheDocument();
  });

  it("does not show transcript section when nodeResult is null", () => {
    renderWithProviders(
      <HumanGatePanel {...defaultProps} nodeResult={null} />
    );

    expect(screen.queryByText("Chat Transcript")).not.toBeInTheDocument();
  });

  it("renders FileUploadZone within the panel", () => {
    renderWithProviders(<HumanGatePanel {...defaultProps} />);

    expect(screen.getByTestId("file-upload-zone")).toBeInTheDocument();
    expect(screen.getByText("Attach files — drag & drop or click to browse")).toBeInTheDocument();
  });

  it("renders ArtifactList when requiredArtifacts is non-null with groups", () => {
    const requiredArtifacts = [
      {
        nodeExecutionId: "exec-pred-1",
        nodeLabel: "Planning Node",
        artifacts: [{ name: "spec_and_plan.md", description: "Spec and plan", required: false }],
      },
    ];
    renderWithProviders(
      <HumanGatePanel {...defaultProps} requiredArtifacts={requiredArtifacts} />
    );

    expect(screen.getByTestId("artifact-list-mock")).toBeInTheDocument();
    expect(screen.getByText("ArtifactList (1 groups)")).toBeInTheDocument();
  });

  it("shows the plan's architecture changes right after its artifacts", () => {
    const requiredArtifacts = [
      {
        nodeExecutionId: "plan-exec",
        nodeLabel: "plan",
        artifacts: [{ name: "maps.json", description: null, required: false }],
      },
    ];
    renderWithProviders(<HumanGatePanel {...defaultProps} requiredArtifacts={requiredArtifacts} />);

    const artifacts = screen.getByTestId("artifact-list-mock");
    const maps = screen.getByTestId("architecture-changes-mock");
    expect(maps).toHaveTextContent("ArchitectureChanges (1 groups)");
    expect(artifacts.compareDocumentPosition(maps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps the architecture section out of a Supervisor routing gate", () => {
    renderWithProviders(
      <HumanGatePanel
        {...defaultProps}
        requiredArtifacts={[]}
        decisionOptions={["route:implement", "route:final_approval"]}
      />
    );

    expect(screen.queryByTestId("architecture-changes-mock")).not.toBeInTheDocument();
  });

  it("does not render accordion group labels when using ArtifactList", () => {
    const requiredArtifacts = [
      {
        nodeExecutionId: "exec-pred-1",
        nodeLabel: "Planning Node",
        artifacts: [{ name: "spec_and_plan.md", description: "Spec and plan", required: false }],
      },
    ];
    renderWithProviders(
      <HumanGatePanel {...defaultProps} requiredArtifacts={requiredArtifacts} />
    );

    // Old accordion did not use ArtifactList; now it does — no per-group button
    expect(screen.queryByText("Waiting for Planning Node to complete.")).not.toBeInTheDocument();
  });

  it("renders nothing for artifacts section when requiredArtifacts is empty array", () => {
    renderWithProviders(
      <HumanGatePanel {...defaultProps} requiredArtifacts={[]} />
    );

    // With empty non-null array, no group labels should be visible
    expect(screen.queryByText("Planning Node")).not.toBeInTheDocument();
  });

  it("falls back to predecessor outputs when requiredArtifacts is null", () => {
    const predecessorOutputs = [
      { nodeLabel: "Previous Node", result: "predecessor result", execId: "pred-exec-1" },
    ];
    renderWithProviders(
      <HumanGatePanel
        {...defaultProps}
        requiredArtifacts={null}
        predecessorOutputs={predecessorOutputs}
      />
    );

    expect(screen.getByText("Previous Step Output")).toBeInTheDocument();
    expect(screen.getByText("predecessor result")).toBeInTheDocument();
  });

  it("passes selected files to signalMutation.mutate as files param", async () => {
    const user = userEvent.setup();
    renderWithProviders(<HumanGatePanel {...defaultProps} />);

    const file = new File(["evidence"], "evidence.png", { type: "image/png" });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(fileInput, file);

    await user.click(screen.getByText("Approve"));

    expect(mockMutate).toHaveBeenCalledWith(
      {
        nodeExecId: "exec-1",
        decision: "approved",
        feedback: "",
        files: [file],
        clickKey: expect.any(String),
      },
      expect.objectContaining({ onSuccess: expect.any(Function) })
    );
  });

  describe("v23 Approve Spec & Plan gate", () => {
    const approveSpecProps = {
      ...defaultProps,
      nodeLabel: "approve_spec_and_plan",
      decisionOptions: ["approved", "rereview", "redraft"],
    };

    it("renders Approve / Re-review / Redraft buttons (no Reject)", () => {
      renderWithProviders(<HumanGatePanel {...approveSpecProps} />);
      expect(screen.getByText("Approve")).toBeInTheDocument();
      expect(screen.getByText("Re-review")).toBeInTheDocument();
      expect(screen.getByText("Redraft")).toBeInTheDocument();
      expect(screen.queryByText("Reject")).not.toBeInTheDocument();
    });

    it("submits 'rereview' with human_guidance.md attached when guidance is typed", async () => {
      const user = userEvent.setup();
      renderWithProviders(<HumanGatePanel {...approveSpecProps} />);

      const textarea = screen.getByPlaceholderText("Provide feedback for the AI agent...");
      await user.type(textarea, "Tighten architecture");
      await user.click(screen.getByText("Re-review"));

      expect(mockMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          decision: "rereview",
          feedback: "Tighten architecture",
          files: expect.arrayContaining([
            expect.objectContaining({ name: "human_guidance.md" }),
          ]),
        }),
        expect.any(Object),
      );
    });

    it("submits 'redraft' for the Redraft button with guidance attached", async () => {
      const user = userEvent.setup();
      renderWithProviders(<HumanGatePanel {...approveSpecProps} />);
      // redraft requires feedback (same policy as rejected/rereview)
      const textarea = screen.getByPlaceholderText("Provide feedback for the AI agent...");
      await user.type(textarea, "Full re-author needed — drop entirely");
      await user.click(screen.getByText("Redraft"));
      expect(mockMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          decision: "redraft",
          files: expect.arrayContaining([
            expect.objectContaining({ name: "human_guidance.md" }),
          ]),
        }),
        expect.any(Object),
      );
    });

    it("disables Redraft until feedback is typed", async () => {
      renderWithProviders(<HumanGatePanel {...approveSpecProps} />);
      expect(screen.getByTestId("gate-redraft-button")).toBeDisabled();
    });

    it("caps the feedback box at MAX_GATE_FEEDBACK_LENGTH and submits a human_guidance.md within the cap", async () => {
      const user = userEvent.setup();
      renderWithProviders(<HumanGatePanel {...approveSpecProps} />);

      const textarea = screen.getByTestId("gate-feedback-input") as HTMLTextAreaElement;
      expect(textarea).toHaveAttribute("maxLength", String(MAX_GATE_FEEDBACK_LENGTH));

      // Paste one character past the cap rather than typing 20001 keystrokes.
      await user.click(textarea);
      await user.paste("a".repeat(MAX_GATE_FEEDBACK_LENGTH + 1));
      expect(textarea.value).toHaveLength(MAX_GATE_FEEDBACK_LENGTH);

      await user.click(screen.getByText("Re-review"));

      expect(mockMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          decision: "rereview",
          feedback: "a".repeat(MAX_GATE_FEEDBACK_LENGTH),
          files: expect.arrayContaining([
            expect.objectContaining({ name: "human_guidance.md" }),
          ]),
        }),
        expect.any(Object),
      );
    });

    it("relabels buttons under alternative_proposal trigger", () => {
      renderWithProviders(
        <HumanGatePanel
          {...approveSpecProps}
          triggerDecision="need_human_decision:alternative_proposal"
        />,
      );
      expect(screen.getByText("Stay with current spec")).toBeInTheDocument();
      expect(screen.getByText("Accept alternative")).toBeInTheDocument();
      expect(screen.getByText("Alternative design proposed")).toBeInTheDocument();
    });

    it("renders review_conflict banner when triggered by it", () => {
      renderWithProviders(
        <HumanGatePanel
          {...approveSpecProps}
          triggerDecision="need_human_decision:review_conflict"
        />,
      );
      expect(screen.getByText("Review conflict detected")).toBeInTheDocument();
    });
  });

  describe("roadmap candidate breakdown", () => {
    const candidateBreakdown = {
      milestones: [],
      epics: [
        {
          title: "Add dark mode",
          description: "Support a dark theme across the app",
          motivation: "Users have asked for this repeatedly",
          repos: ["repo-a", "repo-b"],
          priority: "High",
          stories: [
            {
              title: "Theme toggle",
              description: "Add a toggle in settings",
              tasks: [{ title: "Build toggle component", description: "New UI component" }],
            },
          ],
        },
      ],
      dependencies: [],
    };

    it("renders the breakdown editor when candidateBreakdown is present", async () => {
      renderWithProviders(
        <HumanGatePanel {...defaultProps} candidateBreakdown={candidateBreakdown} />
      );

      await userEvent.setup().click(screen.getByTestId("candidate-view-cards"));
      expect(screen.getByTestId("roadmap-candidate-breakdown")).toBeInTheDocument();
      expect(screen.getByDisplayValue("Add dark mode")).toBeInTheDocument();
      expect(screen.getByDisplayValue("Theme toggle")).toBeInTheDocument();
      expect(screen.getByDisplayValue("Build toggle component")).toBeInTheDocument();
    });

    it("does not render the breakdown editor when candidateBreakdown is null", () => {
      renderWithProviders(
        <HumanGatePanel {...defaultProps} candidateBreakdown={null} />
      );

      expect(screen.queryByTestId("roadmap-candidate-breakdown")).not.toBeInTheDocument();
    });

    it("does not render the breakdown editor when candidateBreakdown is absent (no visible change)", () => {
      renderWithProviders(<HumanGatePanel {...defaultProps} />);

      expect(screen.queryByTestId("roadmap-candidate-breakdown")).not.toBeInTheDocument();
    });

    it("includes editedCandidates in the signal payload on Approve, reflecting edits", async () => {
      const user = userEvent.setup();
      renderWithProviders(
        <HumanGatePanel {...defaultProps} candidateBreakdown={candidateBreakdown} />
      );

      await user.click(screen.getByTestId("candidate-view-cards"));
      const titleInput = screen.getByDisplayValue("Add dark mode");
      await user.clear(titleInput);
      await user.type(titleInput, "Add dark and light mode");

      await user.click(screen.getByText("Approve"));

      expect(mockMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          nodeExecId: "exec-1",
          decision: "approved",
          editedCandidates: expect.objectContaining({
            epics: [expect.objectContaining({ title: "Add dark and light mode" })],
          }),
        }),
        expect.objectContaining({ onSuccess: expect.any(Function) })
      );
    });

    it("preserves existingId on an anchored Epic in the approve payload's editedCandidates", async () => {
      const user = userEvent.setup();
      const extensionBreakdown = {
        milestones: [],
        epics: [
          {
            title: "Add dark mode",
            description: "Support a dark theme across the app",
            motivation: "Users have asked for this repeatedly",
            repos: ["repo-a", "repo-b"],
            priority: "High",
            existingId: "epic-uuid-1",
            stories: [
              {
                title: "Theme toggle",
                description: "Add a toggle in settings",
                tasks: [{ title: "Build toggle component", description: "New UI component" }],
              },
            ],
          },
        ],
        dependencies: [],
      };
      renderWithProviders(
        <HumanGatePanel {...defaultProps} candidateBreakdown={extensionBreakdown} />
      );

      await user.click(screen.getByText("Approve"));

      expect(mockMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          nodeExecId: "exec-1",
          decision: "approved",
          editedCandidates: expect.objectContaining({
            epics: [expect.objectContaining({ existingId: "epic-uuid-1" })],
          }),
        }),
        expect.objectContaining({ onSuccess: expect.any(Function) })
      );
    });

    it("does not include editedCandidates in the signal payload when candidateBreakdown was absent", async () => {
      const user = userEvent.setup();
      renderWithProviders(<HumanGatePanel {...defaultProps} />);

      await user.click(screen.getByText("Approve"));

      expect(mockMutate).toHaveBeenCalledWith(
        { nodeExecId: "exec-1", decision: "approved", feedback: "", files: [], clickKey: expect.any(String) },
        expect.objectContaining({ onSuccess: expect.any(Function) })
      );
    });
  });

  describe("Supervisor escalation gate", () => {
    const escalation = {
      escalatorLabel: "Code Review",
      escalatorExecId: "escalator-exec-1",
      escalatorLoopGroup: "loop-a",
      category: "blocked_external",
      summary: "CI runner is wedged and cannot be reached.",
    };
    const escalationProps = {
      ...defaultProps,
      nodeLabel: "Supervisor",
      decisionOptions: ["route:qa_review", "route:implement", "route:final_approval"],
      escalation,
    };

    it("delegates to EscalationGatePanel instead of the normal Approve/Reject flow", () => {
      renderWithProviders(<HumanGatePanel {...escalationProps} />);

      expect(screen.getByTestId("escalation-gate-panel")).toBeInTheDocument();
      expect(screen.queryByText("Approve")).not.toBeInTheDocument();
      expect(screen.queryByText("Reject")).not.toBeInTheDocument();
    });

    // Regression coverage: ArtifactResolutionService synthesises exactly one required-artifact
    // group for every Supervisor gate — the escalating node's escalation.md, flagged required.
    // HumanGatePanel already receives `requiredArtifacts` as a prop for the ordinary-gate path;
    // it must also thread it into EscalationGatePanel, not drop it on the floor.
    it("threads requiredArtifacts into EscalationGatePanel (the escalator's required escalation.md)", () => {
      const requiredArtifacts = [
        {
          nodeExecutionId: "escalator-exec-1",
          nodeLabel: "Code Review",
          artifacts: [
            { name: "escalation.md", description: "Why this run was escalated to the Supervisor", required: true },
          ],
        },
      ];
      renderWithProviders(
        <HumanGatePanel {...escalationProps} requiredArtifacts={requiredArtifacts} />
      );

      expect(screen.getByTestId("artifact-list-mock")).toBeInTheDocument();
      expect(screen.getByText("ArtifactList (1 groups)")).toBeInTheDocument();
    });

    it("renders the escalator context from the escalation prop", () => {
      renderWithProviders(<HumanGatePanel {...escalationProps} />);

      expect(screen.getByText("Code Review")).toBeInTheDocument();
      expect(screen.getByText("CI runner is wedged and cannot be reached.")).toBeInTheDocument();
    });

    // Regression coverage for the mandatory fall-through fix: before it, any GateTrigger kind
    // the old if/else chain didn't recognize (environment, blocked_external) fell through to
    // the alternative_proposal banner — a confidently wrong label. EscalationGatePanel reuses
    // the same TriggerBanner HumanGatePanel does, so this proves the fix end to end.
    it("does not mislabel an environment escalation as an alternative design proposal", () => {
      renderWithProviders(
        <HumanGatePanel
          {...escalationProps}
          escalation={{ ...escalation, category: "environment" }}
        />
      );

      expect(screen.queryByText("Alternative design proposed")).not.toBeInTheDocument();
      expect(screen.getByText("Environment issue")).toBeInTheDocument();
    });

    it("submits the chosen route: decision with human_guidance.md attached when guidance is typed", async () => {
      const user = userEvent.setup();
      renderWithProviders(<HumanGatePanel {...escalationProps} />);

      await user.type(screen.getByTestId("escalation-guidance-input"), "Send to QA");
      await user.click(screen.getByTestId("escalation-target-picker"));
      await user.click(screen.getByTestId("escalation-target-option-qa_review"));
      await user.click(screen.getByTestId("escalation-confirm-button"));

      expect(mockMutate).toHaveBeenCalledWith(
        {
          nodeExecId: "exec-1",
          decision: "route:qa_review",
          feedback: "Send to QA",
          files: [expect.objectContaining({ name: "human_guidance.md" })],
          clickKey: expect.any(String),
        },
        expect.objectContaining({ onSuccess: expect.any(Function) })
      );
    });

    it("submits with an empty files array when no guidance is typed", async () => {
      const user = userEvent.setup();
      renderWithProviders(<HumanGatePanel {...escalationProps} />);

      await user.click(screen.getByTestId("escalation-target-picker"));
      await user.click(screen.getByTestId("escalation-target-option-implement"));
      await user.click(screen.getByTestId("escalation-confirm-button"));

      expect(mockMutate).toHaveBeenCalledWith(
        { nodeExecId: "exec-1", decision: "route:implement", feedback: "", files: [], clickKey: expect.any(String) },
        expect.objectContaining({ onSuccess: expect.any(Function) })
      );
    });
  });

  describe("v23 Final Approval gate", () => {
    const finalApprovalProps = {
      ...defaultProps,
      nodeLabel: "final_approval",
      decisionOptions: ["approved", "rereview"],
    };

    it("renders Approve and Re-review only — no Reject, no Redraft", () => {
      renderWithProviders(<HumanGatePanel {...finalApprovalProps} />);
      expect(screen.getByText("Approve")).toBeInTheDocument();
      expect(screen.getByText("Re-review")).toBeInTheDocument();
      expect(screen.queryByText("Redraft")).not.toBeInTheDocument();
      expect(screen.queryByText("Reject")).not.toBeInTheDocument();
    });

    it("submits 'rereview' on Re-review click with guidance attached", async () => {
      const user = userEvent.setup();
      renderWithProviders(<HumanGatePanel {...finalApprovalProps} />);
      const textarea = screen.getByPlaceholderText("Provide feedback for the AI agent...");
      await user.type(textarea, "Re-review the auth flow");
      await user.click(screen.getByText("Re-review"));
      expect(mockMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          decision: "rereview",
          files: expect.arrayContaining([
            expect.objectContaining({ name: "human_guidance.md" }),
          ]),
        }),
        expect.any(Object),
      );
    });
  });

  describe("merge-on-approval notice", () => {
    const pr = {
      id: "pr-1",
      workflowRunId: "run-1",
      gitRepoId: "repo-1",
      nodeExecutionId: null,
      prUrl: "https://github.com/org/repo/pull/1",
      prNumber: 1,
      title: "feat: x",
      repoName: "repo",
      repoUrl: "https://github.com/org/repo",
      createdAt: new Date().toISOString(),
      state: "open" as const,
      mergedAt: null,
    };

    it("renders the notice with one item per PR when mergeOnApproval is set", () => {
      renderWithProviders(
        <HumanGatePanel
          {...defaultProps}
          mergeOnApproval={{ method: "squash", pullRequests: [pr] }}
        />
      );

      expect(screen.getByTestId("merge-on-approval-notice")).toBeInTheDocument();
      expect(screen.getByText(/repo #1/)).toBeInTheDocument();
    });

    it("words each item by what approving will do to that PR", () => {
      renderWithProviders(
        <HumanGatePanel
          {...defaultProps}
          mergeOnApproval={{
            method: "squash",
            pullRequests: [
              { ...pr, id: "pr-open", prNumber: 1 },
              { ...pr, id: "pr-merged", prNumber: 2, state: "closed", mergedAt: "2026-01-01T00:00:00Z" },
              { ...pr, id: "pr-closed", prNumber: 3, state: "closed" },
            ],
          }}
        />
      );

      const items = within(screen.getByTestId("merge-on-approval-notice")).getAllByRole("listitem");
      expect(items.map((li) => li.textContent)).toEqual([
        "repo #1 — will be merged",
        "repo #2 — already merged",
        "repo #3 — closed — will be skipped",
      ]);
      expect(screen.getByText(/\(squash\)/)).toBeInTheDocument();
    });

    it("renders no notice when mergeOnApproval is null", () => {
      renderWithProviders(<HumanGatePanel {...defaultProps} mergeOnApproval={null} />);

      expect(screen.queryByTestId("merge-on-approval-notice")).not.toBeInTheDocument();
    });

    it("renders no notice when the pull request list is empty", () => {
      renderWithProviders(
        <HumanGatePanel
          {...defaultProps}
          mergeOnApproval={{ method: "squash", pullRequests: [] }}
        />
      );

      expect(screen.queryByTestId("merge-on-approval-notice")).not.toBeInTheDocument();
    });

    it("renders no notice on an escalation gate even when mergeOnApproval is set", () => {
      renderWithProviders(
        <HumanGatePanel
          {...defaultProps}
          decisionOptions={["route:implement", "route:supervisor"]}
          mergeOnApproval={{ method: "squash", pullRequests: [pr] }}
        />
      );

      expect(screen.queryByTestId("merge-on-approval-notice")).not.toBeInTheDocument();
    });
  });

  describe("held approval notice", () => {
    const stamp: GateStampResponse = {
      id: "stamp-1",
      gateTemplateNodeId: "node-gate",
      gateLabel: "Review Node",
      status: "pending",
      recheckRounds: 1,
      maxRecheckRounds: 2,
      voidReason: null,
      supersededByReviewer: false,
      parkedNodeExecutionId: null,
      createdAt: "2026-10-11T00:00:00Z",
      updatedAt: "2026-10-11T00:00:00Z",
    };

    it("shows this gate's held approval", () => {
      mockGateStamps = [{ ...stamp, gateLabel: defaultProps.nodeLabel }];
      renderWithProviders(<HumanGatePanel {...defaultProps} />);

      expect(screen.getByTestId("gate-held-notice")).toBeInTheDocument();
    });

    it("ignores another gate's held approval", () => {
      mockGateStamps = [{ ...stamp, gateLabel: "approve_spec_and_plan" }];
      renderWithProviders(<HumanGatePanel {...defaultProps} />);

      expect(screen.queryByTestId("gate-held-notice")).not.toBeInTheDocument();
    });
  });

  describe("story task deletions", () => {
    const del = { taskId: "t1", title: "Old Task", reason: "not mentioned by the plan" };
    const blk = {
      taskId: "t1",
      title: "Kept Task",
      blockingType: "task" as const,
      blockingId: "x1",
      blockingTitle: "Outside work",
    };
    const doc = { milestones: [], epics: [], dependencies: [] };
    const follows = (a: HTMLElement, b: HTMLElement) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

    it("shows the deletions before the candidate breakdown", () => {
      renderWithProviders(
        <HumanGatePanel {...defaultProps} storyTaskDeletions={[del]} candidateBreakdown={doc} />
      );
      expect(
        follows(screen.getByTestId("gate-story-task-deletions"), screen.getByTestId("roadmap-candidate-review"))
      ).toBe(true);
    });

    describe("approving a plan whose deletions other work waits on", () => {
      const waiter = {
        dependencyId: "dep-1",
        type: "task" as const,
        id: "w1",
        title: "Elsewhere",
        parentType: "story" as const,
        parentId: "s2",
        parentTitle: "Another Story",
      };
      const waited = { ...del, waiting: [waiter] };

      it("asks first, and sends the waits it showed once confirmed", async () => {
        const user = userEvent.setup();
        renderWithProviders(<HumanGatePanel {...defaultProps} storyTaskDeletions={[waited]} />);

        await user.click(screen.getByText("Approve"));

        expect(mockMutate).not.toHaveBeenCalled();
        const dialog = screen.getByTestId("gate-outside-waits-dialog");
        expect(dialog).toHaveTextContent("Approving deletes 1 Task that work outside this Story waits on");
        expect(dialog).toHaveTextContent("Task 'Elsewhere' in Story 'Another Story'");

        await user.click(screen.getByTestId("gate-outside-waits-confirm"));

        expect(mockMutate).toHaveBeenCalledWith(
          expect.objectContaining({ decision: "approved", confirmedWaits: ["dep-1"] }),
          expect.objectContaining({ onSuccess: expect.any(Function) })
        );
      });

      it("sends a fresh click key with each confirmation", async () => {
        const user = userEvent.setup();
        renderWithProviders(<HumanGatePanel {...defaultProps} storyTaskDeletions={[waited]} />);

        await user.click(screen.getByText("Approve"));
        await user.click(screen.getByTestId("gate-outside-waits-confirm"));
        await user.click(screen.getByText("Approve"));
        await user.click(screen.getByTestId("gate-outside-waits-confirm"));

        expect(mockMutate).toHaveBeenCalledTimes(2);
        const [first, second] = mockMutate.mock.calls.map(([vars]) => vars.clickKey);
        expect(first).toEqual(expect.any(String));
        expect(second).toEqual(expect.any(String));
        expect(second).not.toBe(first);
      });

      it("sends nothing when the reviewer cancels", async () => {
        const user = userEvent.setup();
        renderWithProviders(<HumanGatePanel {...defaultProps} storyTaskDeletions={[waited]} />);

        await user.click(screen.getByText("Approve"));
        await user.click(screen.getByRole("button", { name: "Cancel" }));

        expect(mockMutate).not.toHaveBeenCalled();
        expect(screen.queryByTestId("gate-outside-waits-dialog")).toBeNull();
      });

      it("approves at once, confirming none, when nothing outside waits", async () => {
        const user = userEvent.setup();
        renderWithProviders(<HumanGatePanel {...defaultProps} storyTaskDeletions={[del]} />);

        await user.click(screen.getByText("Approve"));

        expect(screen.queryByTestId("gate-outside-waits-dialog")).toBeNull();
        expect(mockMutate).toHaveBeenCalledWith(
          expect.objectContaining({ decision: "approved", confirmedWaits: [] }),
          expect.anything()
        );
      });

      it("sends no confirmations with a decision other than approve", async () => {
        const user = userEvent.setup();
        renderWithProviders(<HumanGatePanel {...defaultProps} storyTaskDeletions={[waited]} />);

        await user.type(screen.getByPlaceholderText("Provide feedback for the AI agent..."), "No");
        await user.click(screen.getByText("Reject"));

        expect(screen.queryByTestId("gate-outside-waits-dialog")).toBeNull();
        expect(mockMutate.mock.calls[0][0]).not.toHaveProperty("confirmedWaits");
      });
    });

    it("renders no deletion callout when storyTaskDeletions is absent", () => {
      renderWithProviders(<HumanGatePanel {...defaultProps} />);
      expect(screen.queryByTestId("gate-story-task-deletions")).toBeNull();
      expect(screen.queryByTestId("gate-story-task-blockers")).toBeNull();
    });

    it("shows the blocked warning after the deletions", () => {
      renderWithProviders(
        <HumanGatePanel {...defaultProps} storyTaskDeletions={[del]} storyTaskBlockers={[blk]} />
      );
      expect(
        follows(screen.getByTestId("gate-story-task-deletions"), screen.getByTestId("gate-story-task-blockers"))
      ).toBe(true);
    });
  });
});
