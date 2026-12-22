import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import { RunSummaryStrip, RunSummaryMobileBar, RunSummaryDetails } from "../RunSummary";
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

const ATTENTION_FAILED: AttentionNodeRef = {
  templateNodeId: "node-2",
  label: "code_review",
  kind: "failed",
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

beforeEach(() => {
  localStorage.clear();
});

describe("RunSummaryStrip", () => {
  it("returns null with no metadata and no attention node", () => {
    const { container } = renderWithProviders(<RunSummaryStrip run={makeRun()} />);
    expect(container.firstChild).toBeNull();
  });

  it("renders just the attention button when there is no metadata", () => {
    renderWithProviders(
      <RunSummaryStrip run={makeRun()} attentionNode={ATTENTION_GATE} onSelectNode={vi.fn()} />,
    );
    expect(screen.getByTestId("run-attention-button")).toBeInTheDocument();
  });

  it("renders the software project", () => {
    renderWithProviders(
      <RunSummaryStrip
        run={makeRun({ softwareProject: { id: "sp-1", type: "git_repo", name: "my-repo" } })}
      />,
    );
    expect(screen.getByTestId("run-summary-software-project")).toHaveTextContent("my-repo");
  });

  it("renders the roadmap breadcrumb and task status for a task-triggered run", () => {
    const task = makeTask({
      epicId: "epic-1",
      epicTitle: "UI Overhaul",
      storyId: "story-1",
      storyTitle: "Theming",
      status: "in_progress",
    });
    renderWithProviders(<RunSummaryStrip run={makeRun({ task })} />);

    const breadcrumb = screen.getByTestId("roadmap-breadcrumb");
    expect(breadcrumb).toHaveTextContent("UI Overhaul");
    expect(breadcrumb).toHaveTextContent("Theming");
    expect(screen.getByTestId("run-summary-task-status")).toHaveTextContent("in progress");
  });

  it("names the Story spec version a Task Delivery run planned against", () => {
    renderWithProviders(<RunSummaryStrip run={makeRun({ task: makeTask(), storySpecVersion: 3 })} />);

    expect(screen.getByTestId("run-summary-spec-version")).toHaveTextContent("Planned against spec v3");
  });

  it("names no spec version for a run that planned against none", () => {
    renderWithProviders(<RunSummaryStrip run={makeRun({ task: makeTask(), storySpecVersion: null })} />);

    expect(screen.queryByTestId("run-summary-spec-version")).not.toBeInTheDocument();
  });

  it("degrades gracefully when a task has an Epic but no resolvable Story", () => {
    const task = makeTask({ epicId: "epic-1", epicTitle: "UI Overhaul", storyId: null, storyTitle: null });
    renderWithProviders(<RunSummaryStrip run={makeRun({ task })} />);

    expect(screen.queryByTestId("roadmap-breadcrumb-story")).not.toBeInTheDocument();
    expect(screen.getByTestId("roadmap-breadcrumb-task")).toHaveTextContent("Add dark mode");
  });

  it("renders PR links inline", () => {
    renderWithProviders(
      <RunSummaryStrip
        run={makeRun({
          pullRequests: [
            {
              id: "pr-1",
              workflowRunId: "run-1",
              gitRepoId: "repo-1",
              nodeExecutionId: null,
              prUrl: "https://github.com/org/repo/pull/42",
              prNumber: 42,
              title: "Add feature",
              repoName: "my-repo",
              repoUrl: "https://github.com/org/repo",
              createdAt: "2024-01-01T00:00:00Z",
              state: null,
              mergedAt: null,
            },
          ],
        })}
      />,
    );
    expect(screen.getByTestId("pull-request-links")).toBeInTheDocument();
    expect(screen.getByTestId("pull-request-link")).toBeInTheDocument();
  });

  it("shows the first-line preview collapsed by default", () => {
    renderWithProviders(
      <RunSummaryStrip run={makeRun({ promptText: "## Add a logout button\n\nmore detail" })} />,
    );
    expect(screen.getByTestId("run-summary-prompt")).toHaveTextContent("Add a logout button");
  });

  it("the toggle expands to markdown and persists to localStorage", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RunSummaryStrip run={makeRun({ promptText: "Add a logout button" })} />);

    await user.click(screen.getByTestId("run-summary-prompt-toggle"));

    expect(localStorage.getItem("run-summary-expanded")).toBe("true");
    expect(screen.getByTestId("run-summary-prompt-toggle")).toHaveAttribute("aria-expanded", "true");
  });

  it("renders expanded when localStorage already holds \"true\"", () => {
    localStorage.setItem("run-summary-expanded", "true");
    renderWithProviders(<RunSummaryStrip run={makeRun({ promptText: "Add a logout button" })} />);

    expect(screen.getByTestId("run-summary-prompt-toggle")).toHaveAttribute("aria-expanded", "true");
  });

  it("the expand button opens the prompt dialog", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RunSummaryStrip run={makeRun({ promptText: "Add a logout button" })} />);

    await user.click(screen.getByTestId("run-summary-prompt-expand"));

    const matches = screen.getAllByText("Add a logout button");
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });

  it("the attention button appears only when both props are given, and calls onSelectNode with the id", async () => {
    const user = userEvent.setup();
    const onSelectNode = vi.fn();
    const { rerender } = renderWithProviders(
      <RunSummaryStrip run={makeRun({ promptText: "x" })} attentionNode={ATTENTION_GATE} />,
    );
    expect(screen.queryByTestId("run-attention-button")).not.toBeInTheDocument();

    rerender(
      <RunSummaryStrip
        run={makeRun({ promptText: "x" })}
        attentionNode={ATTENTION_GATE}
        onSelectNode={onSelectNode}
      />,
    );
    await user.click(screen.getByTestId("run-attention-button"));
    expect(onSelectNode).toHaveBeenCalledWith("node-1");
  });

  it("labels an awaiting_human attention node as Review …", () => {
    renderWithProviders(
      <RunSummaryStrip run={makeRun()} attentionNode={ATTENTION_GATE} onSelectNode={vi.fn()} />,
    );
    expect(screen.getByTestId("run-attention-button")).toHaveTextContent("Review Review Gate");
  });

  it("labels a failed attention node as Failed: …", () => {
    renderWithProviders(
      <RunSummaryStrip run={makeRun()} attentionNode={ATTENTION_FAILED} onSelectNode={vi.fn()} />,
    );
    expect(screen.getByTestId("run-attention-button")).toHaveTextContent("Failed: Code Review");
  });

  it("shows a held approval even when there is no other metadata", () => {
    renderWithProviders(<RunSummaryStrip run={makeRun()} heldApproval={HELD_APPROVAL} />);
    expect(screen.getByTestId("run-summary-held-approval")).toHaveTextContent(
      "Approval held — re-checking against main (round 1 of 2)",
    );
  });

  it("shows no held-approval chip without one", () => {
    renderWithProviders(
      <RunSummaryStrip
        run={makeRun({ softwareProject: { id: "sp-1", type: "git_repo", name: "my-repo" } })}
        heldApproval={null}
      />,
    );
    expect(screen.queryByTestId("run-summary-held-approval")).not.toBeInTheDocument();
  });
});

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
  it("strip shows the chip and the Story breadcrumb on a story run", () => {
    renderWithProviders(
      <RunSummaryStrip run={makeRun({ story: STORY, graphSnapshot: STORY_SNAPSHOT })} />,
    );
    expect(screen.getByTestId("run-summary-story-tasks")).toBeInTheDocument();
    expect(screen.getByTestId("roadmap-breadcrumb-story")).toHaveAttribute(
      "href",
      "/roadmap/epics/e1/stories/s1",
    );
  });

  it("strip shows no chip on a run that has a Story but is not a story run", () => {
    renderWithProviders(<RunSummaryStrip run={makeRun({ story: STORY })} />);
    expect(screen.queryByTestId("run-summary-story-tasks")).toBeNull();
    expect(screen.getByTestId("roadmap-breadcrumb-story")).toBeInTheDocument();
  });

  it("strip shows no chip on another run", () => {
    renderWithProviders(<RunSummaryStrip run={makeRun({ promptText: "x" })} />);
    expect(screen.queryByTestId("run-summary-story-tasks")).toBeNull();
  });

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
