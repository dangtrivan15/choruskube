import { describe, it, expect, vi, afterEach } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import RunMeta from "../RunMeta";
import type { GateStampResponse, GraphSnapshot, RunResponse } from "@/lib/types";

vi.mock("@/hooks/useStoryRuns", () => ({
  useRunStoryTasks: vi.fn(() => ({
    data: [{ taskId: "t1", title: "T", state: "planned", branches: [], note: null, updatedAt: "2026-12-12T00:00:00Z" }],
    isLoading: false,
  })),
}));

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

const HELD: GateStampResponse = {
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
    startedAt: "2026-12-01T10:00:00Z",
    completedAt: null,
    createdAt: "2026-12-01T09:00:00Z",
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

function renderMeta(run: RunResponse, extra: { title?: string; heldApproval?: GateStampResponse | null } = {}) {
  return renderWithProviders(
    <RunMeta
      run={run}
      title={extra.title ?? run.name ?? run.templateName}
      status={<span data-testid="status-slot">running</span>}
      heldApproval={extra.heldApproval}
    />,
  );
}

const PR = {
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
};

afterEach(() => {
  vi.useRealTimers();
});

describe("RunMeta", () => {
  it("lists the facts in order, as one meta line", () => {
    renderMeta(
      makeRun({
        name: "Add dark mode",
        pullRequests: [PR],
        storySpecVersion: 2,
        autopilotId: "ap-1",
        promptText: "do it",
        story: { id: "s1", title: "S", epicId: "e1", epicTitle: "E" },
        graphSnapshot: STORY_SNAPSHOT,
      }),
      { heldApproval: HELD },
    );

    const items = within(screen.getByTestId("run-header-meta")).getAllByRole("listitem");
    const order = [
      "status-slot",
      "run-summary-held-approval",
      null, // template name
      null, // short id
      "run-summary-story-tasks",
      "pull-request-links",
      "run-summary-spec-version",
      "autopilot-run-badge",
      null, // time
      "run-summary-prompt",
    ];
    expect(items).toHaveLength(order.length);
    order.forEach((id, i) => {
      if (id) expect(within(items[i]).getByTestId(id)).toBeInTheDocument();
    });
    expect(items[2]).toHaveTextContent("Code Review Pipeline");
    expect(items[3]).toHaveTextContent("abc12345");
    expect(items[3].querySelector(".font-mono")).not.toBeNull();
  });

  it("names no template when it is the title", () => {
    renderMeta(makeRun());

    expect(within(screen.getByTestId("run-header-meta")).queryByText("Code Review Pipeline")).toBeNull();
  });

  it("names the template when the title differs", () => {
    renderMeta(makeRun({ name: "Add dark mode" }));

    expect(within(screen.getByTestId("run-header-meta")).getByText("Code Review Pipeline")).toBeInTheDocument();
  });

  it("the Request link opens the request without a first line that repeats the title", async () => {
    const user = userEvent.setup();
    renderMeta(makeRun({ name: "Add a logout button", promptText: "## Add a logout button\n\nUnique body text" }));

    const button = screen.getByTestId("run-summary-prompt");
    expect(button).toHaveAttribute("aria-haspopup", "dialog");
    expect(button).toHaveTextContent("Request");
    await user.click(button);

    expect(await screen.findByText("Unique body text")).toBeInTheDocument();
    expect(screen.queryByText("Add a logout button", { selector: "h1, h2, h3" })).toBeNull();
  });

  it("has no Request link without a request", () => {
    renderMeta(makeRun());
    expect(screen.queryByTestId("run-summary-prompt")).toBeNull();
  });

  it("shows the Tasks chip only on a story run", () => {
    const { unmount } = renderMeta(makeRun({ graphSnapshot: STORY_SNAPSHOT }));
    expect(screen.getByTestId("run-summary-story-tasks")).toBeInTheDocument();
    unmount();

    renderMeta(makeRun());
    expect(screen.queryByTestId("run-summary-story-tasks")).toBeNull();
  });

  it("lists PR links inline", () => {
    renderMeta(makeRun({ pullRequests: [PR] }));

    expect(screen.getByTestId("pull-request-links")).toBeInTheDocument();
    expect(screen.getByTestId("pull-request-link")).toHaveClass("max-w-xs");
  });

  // Status, short id and time are the facts every run has.
  const BARE_FACTS = 3;

  it("shows a held approval", () => {
    renderMeta(makeRun(), { heldApproval: HELD });

    expect(screen.getByTestId("run-summary-held-approval")).toHaveTextContent("round 1 of 2");
  });

  it("without a held approval, has no chip and no fact for it", () => {
    renderMeta(makeRun(), { heldApproval: null });

    expect(screen.queryByTestId("run-summary-held-approval")).toBeNull();
    expect(within(screen.getByTestId("run-header-meta")).getAllByRole("listitem")).toHaveLength(BARE_FACTS);
  });

  it("names the spec version a run planned against", () => {
    renderMeta(makeRun({ storySpecVersion: 3 }));

    expect(screen.getByTestId("run-summary-spec-version")).toHaveTextContent("Planned against spec v3");
  });

  it("without a spec version, has no note and no fact for it", () => {
    renderMeta(makeRun({ storySpecVersion: null }));

    expect(screen.queryByTestId("run-summary-spec-version")).toBeNull();
    expect(within(screen.getByTestId("run-header-meta")).getAllByRole("listitem")).toHaveLength(BARE_FACTS);
  });

  it("marks autopilot only when set", () => {
    const { unmount } = renderMeta(makeRun({ autopilotId: "ap-1" }));
    expect(screen.getByTestId("autopilot-run-badge")).toBeInTheDocument();
    unmount();

    renderMeta(makeRun());
    expect(screen.queryByTestId("autopilot-run-badge")).toBeNull();
  });

  it("reads started ... ago from startedAt", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
    renderMeta(makeRun());

    const time = screen.getByText(/^started /);
    expect(time).toHaveTextContent("started about 2 hours ago");
    expect(time.tagName).toBe("TIME");
    expect(time).toHaveAttribute("dateTime", "2026-12-01T10:00:00Z");
  });

  it("reads created ... ago without a start", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
    renderMeta(makeRun({ startedAt: null }));

    const time = screen.getByText(/^created /);
    expect(time).toHaveTextContent("created about 3 hours ago");
    expect(time).toHaveAttribute("dateTime", "2026-12-01T09:00:00Z");
  });
});
