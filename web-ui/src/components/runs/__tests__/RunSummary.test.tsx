import { describe, it, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import { RunSummaryMobileBar, RunSummaryDetails } from "../RunSummary";
import type { AttentionNodeRef } from "../RunSummary";
import type { GateStampResponse, GraphSnapshot, RunResponse, RunTaskSummary } from "@/lib/types";

vi.mock("@/hooks/useStoryRuns", () => ({
  useRunStoryTasks: vi.fn(() => ({
    data: [{ taskId: "t1", title: "T", state: "planned", branches: [], note: null, updatedAt: "2026-12-12T00:00:00Z" }],
    isLoading: false,
  })),
}));

const STORY = { id: "s1", title: "Ship the billing story", epicId: "e1", epicTitle: "E" };
const STORY_SNAPSHOT: GraphSnapshot = {
  edges: [],
  nodes: [
    {
      template_node_id: "approve_plan",
      label: "approve_plan",
      executor_type: "human",
      is_entrypoint: false,
      config_overrides: { story_task_set: "seed" },
    },
  ],
};

function makeRun(overrides: Partial<RunResponse> = {}): RunResponse {
  return {
    id: "abc12345-6789-0000-0000-000000000000",
    graphTemplateId: "template-1",
    templateName: "Code Review Pipeline",
    name: null,
    status: "running",
    externalRunId: "ext-1",
    graphVersion: 1,
    graphSnapshot: null,
    startedAt: null,
    completedAt: null,
    createdAt: "2024-01-01T00:00:00Z",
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

function makeTask(overrides: Partial<RunTaskSummary> = {}): RunTaskSummary {
  return {
    id: "task-1",
    title: "Add dark mode",
    status: "backlog",
    softwareProject: { id: "sp-1", type: "git_repo", name: "my-repo" },
    storyId: null,
    storyTitle: null,
    epicId: null,
    epicTitle: null,
    ...overrides,
  };
}

const ATTENTION_GATE: AttentionNodeRef = {
  templateNodeId: "node-1",
  label: "review_gate",
  kind: "awaiting_human",
};

const HELD_APPROVAL: GateStampResponse = {
  id: "stamp-1",
  gateTemplateNodeId: "node-gate",
  gateLabel: "final_approval",
  status: "pending",
  recheckRounds: 1,
  maxRecheckRounds: 2,
  voidReason: null,
  supersededByReviewer: false,
  parkedNodeExecutionId: null,
  createdAt: "2026-10-11T00:00:00Z",
  updatedAt: "2026-10-11T00:00:00Z",
};

describe("RunSummaryMobileBar", () => {
  it("the info button calls onOpenInfo", async () => {
    const user = userEvent.setup();
    const onOpenInfo = vi.fn();
    renderWithProviders(
      <RunSummaryMobileBar run={makeRun()} onOpenInfo={onOpenInfo} onSelectNode={vi.fn()} />,
    );

    await user.click(screen.getByTestId("run-info-open-button"));
    expect(onOpenInfo).toHaveBeenCalled();
  });

  it("prioritizes task title over project over prompt", () => {
    const task = makeTask({ title: "My Task Title" });
    renderWithProviders(
      <RunSummaryMobileBar
        run={makeRun({
          task,
          softwareProject: { id: "sp-1", type: "git_repo", name: "my-repo" },
          promptText: "A prompt",
        })}
        onOpenInfo={vi.fn()}
        onSelectNode={vi.fn()}
      />,
    );
    expect(screen.getByText("My Task Title")).toBeInTheDocument();
    expect(screen.queryByText("my-repo")).not.toBeInTheDocument();
  });

  it("skips a Story title that is already the page title, falling back to the project", () => {
    renderWithProviders(
      <RunSummaryMobileBar
        run={makeRun({ story: STORY, softwareProject: { id: "sp-1", type: "git_repo", name: "my-repo" } })}
        title={STORY.title}
        onOpenInfo={vi.fn()}
        onSelectNode={vi.fn()}
      />,
    );
    expect(screen.queryByText(STORY.title)).not.toBeInTheDocument();
    expect(screen.getByText("my-repo")).toBeInTheDocument();
  });

  it("draws no bottom border", () => {
    renderWithProviders(<RunSummaryMobileBar run={makeRun()} onOpenInfo={vi.fn()} onSelectNode={vi.fn()} />);
    expect(screen.getByTestId("run-summary-mobile-bar").className).not.toMatch(/\bborder-b\b/);
  });

  it("falls back to the project name when there is no task", () => {
    renderWithProviders(
      <RunSummaryMobileBar
        run={makeRun({ softwareProject: { id: "sp-1", type: "git_repo", name: "my-repo" } })}
        onOpenInfo={vi.fn()}
        onSelectNode={vi.fn()}
      />,
    );
    expect(screen.getByText("my-repo")).toBeInTheDocument();
  });

  it("falls back to the prompt's first line when there is no task or project", () => {
    renderWithProviders(
      <RunSummaryMobileBar
        run={makeRun({ promptText: "Add a logout button" })}
        onOpenInfo={vi.fn()}
        onSelectNode={vi.fn()}
      />,
    );
    expect(screen.getByText("Add a logout button")).toBeInTheDocument();
  });

  it("renders the attention button and calls onSelectNode when given", async () => {
    const user = userEvent.setup();
    const onSelectNode = vi.fn();
    renderWithProviders(
      <RunSummaryMobileBar
        run={makeRun()}
        attentionNode={ATTENTION_GATE}
        onOpenInfo={vi.fn()}
        onSelectNode={onSelectNode}
      />,
    );

    await user.click(screen.getByTestId("run-attention-button"));
    expect(onSelectNode).toHaveBeenCalledWith("node-1");
  });

  it("omits the attention button when there is none", () => {
    renderWithProviders(
      <RunSummaryMobileBar run={makeRun()} onOpenInfo={vi.fn()} onSelectNode={vi.fn()} />,
    );
    expect(screen.queryByTestId("run-attention-button")).not.toBeInTheDocument();
  });

  it("shows a held approval", () => {
    renderWithProviders(
      <RunSummaryMobileBar
        run={makeRun()}
        heldApproval={HELD_APPROVAL}
        onOpenInfo={vi.fn()}
        onSelectNode={vi.fn()}
      />,
    );
    expect(screen.getByTestId("run-summary-held-approval")).toHaveTextContent("round 1 of 2");
  });
});

describe("RunSummaryDetails", () => {
  it("shows the empty-state message when there is no metadata", () => {
    renderWithProviders(<RunSummaryDetails run={makeRun()} />);
    expect(screen.getByText("No run metadata available.")).toBeInTheDocument();
  });

  it("names the Story spec version a Task Delivery run planned against", () => {
    renderWithProviders(<RunSummaryDetails run={makeRun({ task: makeTask(), storySpecVersion: 3 })} />);

    expect(screen.getByTestId("run-summary-spec-version")).toHaveTextContent("Planned against spec v3");
  });

  it("names no spec version for a run that planned against none", () => {
    renderWithProviders(<RunSummaryDetails run={makeRun({ task: makeTask() })} />);

    expect(screen.queryByTestId("run-summary-spec-version")).not.toBeInTheDocument();
  });

  it("its sections are h3", () => {
    renderWithProviders(
      <RunSummaryDetails run={makeRun({ story: STORY, graphSnapshot: STORY_SNAPSHOT, promptText: "x" })} />,
    );
    expect(screen.getByRole("heading", { level: 3, name: "Feature Request" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Story Tasks" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 4 })).toBeNull();
  });

  it("the request's markdown starts at h4, under its h3 section", () => {
    renderWithProviders(<RunSummaryDetails run={makeRun({ promptText: "# Goal\n\nShip it" })} />);
    expect(screen.getByRole("heading", { level: 4, name: "Goal" })).toBeInTheDocument();
  });

  it("lists the Story's Tasks on a story run", () => {
    renderWithProviders(<RunSummaryDetails run={makeRun({ story: STORY, graphSnapshot: STORY_SNAPSHOT })} />);
    expect(screen.getByTestId("run-summary-story-tasks-section")).toBeInTheDocument();
  });

  it("renders the full feature request", () => {
    renderWithProviders(<RunSummaryDetails run={makeRun({ promptText: "Add a logout button" })} />);
    expect(screen.getByTestId("run-summary-prompt")).toHaveTextContent("Add a logout button");
  });

  it("renders the stacked breadcrumb and list-variant PR links", () => {
    const task = makeTask({
      epicId: "epic-1",
      epicTitle: "UI Overhaul",
      storyId: "story-1",
      storyTitle: "Theming",
    });
    renderWithProviders(
      <RunSummaryDetails
        run={makeRun({
          task,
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
        })}
      />,
    );

    const breadcrumb = screen.getByTestId("roadmap-breadcrumb");
    expect(breadcrumb).toHaveAttribute("data-variant", "stacked");
    expect(breadcrumb).toHaveTextContent("UI Overhaul");
    expect(screen.getByText("Pull Requests")).toBeInTheDocument();
  });
});

describe("story run", () => {
  it("mobile bar names the Story when the run has no Task", () => {
    renderWithProviders(
      <RunSummaryMobileBar run={makeRun({ story: STORY })} onOpenInfo={vi.fn()} onSelectNode={vi.fn()} />,
    );
    expect(screen.getByTestId("run-summary-mobile-bar")).toHaveTextContent("Ship the billing story");
  });

  it("details sheet shows the Story Tasks checklist on a story run", () => {
    renderWithProviders(
      <RunSummaryDetails run={makeRun({ story: STORY, graphSnapshot: STORY_SNAPSHOT })} />,
    );
    expect(screen.getByTestId("story-task-checklist")).toBeInTheDocument();
    expect(screen.getByTestId("roadmap-breadcrumb-story")).toBeInTheDocument();
    expect(screen.queryByText("No run metadata available.")).toBeNull();
  });
});
