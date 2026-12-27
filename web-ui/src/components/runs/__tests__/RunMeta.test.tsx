import { describe, it, expect, vi, afterEach } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import RunMeta from "../RunMeta";
import { format } from "date-fns";
import type { GateStampResponse, GraphSnapshot, RunResponse } from "@/lib/types";

function taskRow(taskId: string, state: "planned" | "started" | "built" | "merged") {
  return { taskId, title: taskId, state, branches: [], note: null, updatedAt: "2026-12-12T00:00:00Z" };
}

let storyTasks: ReturnType<typeof taskRow>[] | undefined = [taskRow("t1", "planned")];

vi.mock("@/hooks/useStoryRuns", () => ({
  useRunStoryTasks: vi.fn(() => ({ data: storyTasks, isLoading: false })),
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
  storyTasks = [taskRow("t1", "planned")];
});

const line = () => within(screen.getByTestId("run-header-meta"));
const facts = () => line().getAllByRole("listitem");

async function openDetails() {
  const user = userEvent.setup();
  await user.click(screen.getByTestId("run-summary-details"));
  return { user, popover: await screen.findByTestId("run-details-popover") };
}

describe("RunMeta line", () => {
  it("holds the status, the held approval, merging Tasks, PR chips and Details, in that order", () => {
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

    const order = [
      "status-slot",
      "run-summary-held-approval",
      "run-summary-story-tasks",
      "pull-request-links",
      "run-summary-details",
    ];
    expect(facts()).toHaveLength(order.length);
    order.forEach((id, i) => expect(within(facts()[i]).getByTestId(id)).toBeInTheDocument());
  });

  it("leaves the template, run id, start, Autopilot, spec note and Request off the line", () => {
    renderMeta(
      makeRun({ name: "Add dark mode", storySpecVersion: 2, autopilotId: "ap-1", promptText: "do it" }),
    );

    const text = screen.getByTestId("run-header-meta").textContent;
    expect(text).not.toContain("Code Review Pipeline");
    expect(text).not.toContain("abc12345");
    expect(text).not.toMatch(/started|created/i);
    expect(line().queryByTestId("autopilot-run-badge")).toBeNull();
    expect(line().queryByTestId("run-summary-spec-version")).toBeNull();
    expect(line().queryByTestId("run-summary-prompt")).toBeNull();
  });

  it("a bare run has the status and Details", () => {
    renderMeta(makeRun());
    expect(facts()).toHaveLength(2);
  });

  it("a held approval stays on the line", () => {
    renderMeta(makeRun(), { heldApproval: HELD });
    expect(line().getByTestId("run-summary-held-approval")).toHaveTextContent("round 1 of 2");
  });

  it("PR chips are the repo name and an arrow, named by the full title, linking to the PR", () => {
    renderMeta(makeRun({ pullRequests: [PR] }));

    const chip = line().getByTestId("pull-request-link");
    expect(chip).toHaveAttribute("href", PR.prUrl);
    expect(chip).toHaveAccessibleName(/Add feature/);
    expect(chip).toHaveTextContent("my-repo");
    expect(chip).not.toHaveTextContent("Add feature");
  });

  it("has no PR group without a pull request", () => {
    renderMeta(makeRun());
    expect(line().queryByTestId("pull-request-links")).toBeNull();
  });
});

describe("RunMeta Tasks chip", () => {
  it("shows while some Task is not yet merged", () => {
    storyTasks = [taskRow("t1", "merged"), taskRow("t2", "built"), taskRow("t3", "planned")];
    renderMeta(makeRun({ graphSnapshot: STORY_SNAPSHOT }));
    expect(line().getByTestId("run-summary-story-tasks")).toHaveTextContent("Tasks 1 of 3 merged");
  });

  it("goes once every Task is merged", () => {
    storyTasks = [taskRow("t1", "merged"), taskRow("t2", "merged")];
    renderMeta(makeRun({ graphSnapshot: STORY_SNAPSHOT }));
    expect(screen.queryByTestId("run-summary-story-tasks")).toBeNull();
  });

  it("opens the Story Tasks list", async () => {
    storyTasks = [taskRow("t1", "merged"), taskRow("t2", "built")];
    renderMeta(makeRun({ graphSnapshot: STORY_SNAPSHOT }));
    await userEvent.click(screen.getByTestId("run-summary-story-tasks"));
    expect(await screen.findByTestId("story-task-checklist")).toBeInTheDocument();
    expect(screen.getByText("Story Tasks")).toBeInTheDocument();
  });

  it("an open Story Tasks list stays open, with focus inside it, when the last Task merges", async () => {
    const user = userEvent.setup();
    storyTasks = [taskRow("t1", "merged"), taskRow("t2", "built")];
    const run = makeRun({ graphSnapshot: STORY_SNAPSHOT });
    const ui = () => (
      <RunMeta run={run} title={run.templateName} status={<span>running</span>} />
    );
    const { rerender } = renderWithProviders(ui());
    await user.click(screen.getByTestId("run-summary-story-tasks"));
    const dialog = await screen.findByRole("dialog", { name: "Story Tasks" });

    storyTasks = [taskRow("t1", "merged"), taskRow("t2", "merged")];
    rerender(ui());

    expect(screen.queryByTestId("run-summary-story-tasks")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Story Tasks" })).toBe(dialog);
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("is not shown before the Tasks are known, or when the run is not a story run", () => {
    storyTasks = undefined;
    const { unmount } = renderMeta(makeRun({ graphSnapshot: STORY_SNAPSHOT }));
    expect(screen.queryByTestId("run-summary-story-tasks")).toBeNull();
    unmount();

    storyTasks = [taskRow("t1", "planned")];
    renderMeta(makeRun());
    expect(screen.queryByTestId("run-summary-story-tasks")).toBeNull();
  });
});

describe("RunMeta Details", () => {
  it("names the template for every run, even when it is the title", async () => {
    renderMeta(makeRun());
    const { popover } = await openDetails();
    expect(popover).toHaveTextContent("Code Review Pipeline");
  });

  it("shows the run id in full, in mono, and copies it", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    renderMeta(makeRun());
    const { user, popover } = await openDetails();
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    expect(within(popover).getByText("abc12345-6789-0000-0000-000000000000")).toHaveClass("font-mono");
    await user.click(within(popover).getByRole("button", { name: "Copy run id" }));
    expect(writeText).toHaveBeenCalledWith("abc12345-6789-0000-0000-000000000000");
  });

  it("gives the start as an exact date and time and a relative age", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
    renderMeta(makeRun());
    const { popover } = await openDetails();

    const started = within(popover).getByTestId("run-details-started");
    expect(started).toHaveTextContent(`Started ${format(new Date("2026-12-01T10:00:00Z"), "MMM d, yyyy 'at' HH:mm")}`);
    expect(started).toHaveTextContent("about 2 hours ago");
    expect(within(started).getAllByText(/./, { selector: "time" })[0]).toHaveAttribute("dateTime", "2026-12-01T10:00:00Z");
  });

  it("reads Created from createdAt for a run that has not started", async () => {
    renderMeta(makeRun({ startedAt: null }));
    const { popover } = await openDetails();
    expect(within(popover).getByTestId("run-details-started")).toHaveTextContent(
      `Created ${format(new Date("2026-12-01T09:00:00Z"), "MMM d, yyyy 'at' HH:mm")}`,
    );
  });

  it("links Autopilot, names the spec version, and lists each PR by repo and full title", async () => {
    renderMeta(makeRun({ autopilotId: "ap-1", storySpecVersion: 3, pullRequests: [PR] }));
    const { popover } = await openDetails();

    expect(within(popover).getByRole("link", { name: /Autopilot/ })).toHaveAttribute("href", "/autopilot");
    expect(within(popover).getByTestId("run-summary-spec-version")).toHaveTextContent("Planned against spec v3");
    const pr = within(popover).getByRole("link", { name: /my-repo\s+Add feature/ });
    expect(pr).toHaveAttribute("href", PR.prUrl);
  });

  it("shows each pull request's state beside its repo and title, and none for an unknown state", async () => {
    renderMeta(
      makeRun({
        pullRequests: [
          { ...PR, id: "a", state: "closed", mergedAt: "2026-12-02T00:00:00Z" },
          { ...PR, id: "b", repoName: "other-repo", title: "Second", state: "open" },
          { ...PR, id: "c", repoName: "third-repo", title: "Third", state: null },
        ],
      }),
    );
    const { popover } = await openDetails();

    const states = within(popover).getAllByTestId("pull-request-state");
    expect(states.map((s) => s.textContent)).toEqual(["Merged", "Open"]);
    const first = within(popover).getByRole("link", { name: /my-repo/ }).closest("li");
    expect(within(first as HTMLElement).getByTestId("pull-request-state")).toHaveTextContent("Merged");
  });

  it("a story run's Details has a Story Tasks row that opens the list, even once every Task is merged", async () => {
    storyTasks = [taskRow("t1", "merged"), taskRow("t2", "merged")];
    renderMeta(makeRun({ graphSnapshot: STORY_SNAPSHOT }));
    expect(screen.queryByTestId("run-summary-story-tasks")).toBeNull();
    const { user, popover } = await openDetails();

    await user.click(within(popover).getByTestId("run-details-story-tasks"));
    expect(await screen.findByRole("dialog", { name: "Story Tasks" })).toBeInTheDocument();
    expect(await screen.findByTestId("story-task-checklist")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId("run-details-popover")).toBeNull());
  });

  it("returns focus to Details when the Story Tasks list closes and no chip is left", async () => {
    storyTasks = [taskRow("t1", "merged")];
    renderMeta(makeRun({ graphSnapshot: STORY_SNAPSHOT }));
    const { user, popover } = await openDetails();
    await user.click(within(popover).getByTestId("run-details-story-tasks"));
    await screen.findByRole("dialog", { name: "Story Tasks" });
    await waitFor(() => expect(screen.queryByTestId("run-details-popover")).toBeNull());

    await user.click(within(screen.getByRole("dialog", { name: "Story Tasks" })).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Story Tasks" })).toBeNull());
    await waitFor(() => expect(screen.getByTestId("run-summary-details")).toHaveFocus());
  });

  it("a run that is not a story run has no Story Tasks row", async () => {
    renderMeta(makeRun());
    const { popover } = await openDetails();
    expect(within(popover).queryByTestId("run-details-story-tasks")).toBeNull();
  });

  it("copying without the Clipboard API selects the id so it can be copied by hand, and says so", async () => {
    renderMeta(makeRun());
    const { user, popover } = await openDetails();
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });

    await user.click(within(popover).getByRole("button", { name: "Copy run id" }));
    expect(window.getSelection()?.toString()).toBe("abc12345-6789-0000-0000-000000000000");
    expect(within(popover).getByRole("status")).toHaveTextContent(/select|copy it/i);
  });

  it("a rejected copy selects the id and says so", async () => {
    renderMeta(makeRun());
    const { user, popover } = await openDetails();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
      configurable: true,
    });

    await user.click(within(popover).getByRole("button", { name: "Copy run id" }));
    await waitFor(() => expect(within(popover).getByRole("status")).toHaveTextContent(/select|copy it/i));
    expect(window.getSelection()?.toString()).toBe("abc12345-6789-0000-0000-000000000000");
  });

  it("a copy that works says Copied", async () => {
    renderMeta(makeRun());
    const { user, popover } = await openDetails();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });

    await user.click(within(popover).getByRole("button", { name: "Copy run id" }));
    await waitFor(() => expect(within(popover).getByRole("status")).toHaveTextContent("Copied"));
  });

  it("omits what the run does not have", async () => {
    renderMeta(makeRun());
    const { popover } = await openDetails();

    expect(within(popover).queryByRole("link")).toBeNull();
    expect(within(popover).queryByTestId("run-summary-spec-version")).toBeNull();
    expect(within(popover).queryByTestId("run-summary-prompt")).toBeNull();
  });

  it("Request closes Details and opens the request without a first line that repeats the title", async () => {
    renderMeta(makeRun({ name: "Add a logout button", promptText: "## Add a logout button\n\nUnique body text" }));
    const { user, popover } = await openDetails();

    const button = within(popover).getByTestId("run-summary-prompt");
    expect(button).toHaveAttribute("aria-haspopup", "dialog");
    await user.click(button);

    expect(await screen.findByText("Unique body text")).toBeInTheDocument();
    expect(screen.queryByText("Add a logout button", { selector: "h1, h2, h3" })).toBeNull();
    await waitFor(() => expect(screen.queryByTestId("run-details-popover")).toBeNull());
  });

  it("is a dialog named Run details, opened by a button of the same name, not the panel's Details", async () => {
    renderMeta(makeRun());
    const trigger = screen.getByRole("button", { name: "Run details" });
    expect(trigger).toHaveTextContent("Details");
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();

    await userEvent.click(trigger);
    expect(await screen.findByRole("dialog", { name: "Run details" })).toBe(screen.getByTestId("run-details-popover"));
  });

  it("returns focus to Details after the request is opened and closed", async () => {
    renderMeta(makeRun({ promptText: "body text" }));
    const { user, popover } = await openDetails();

    await user.click(within(popover).getByTestId("run-summary-prompt"));
    expect(await screen.findByText("body text")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("body text")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("run-summary-details")).toHaveFocus());
  });

  it("opens from the keyboard and closes on Escape, returning focus to Details", async () => {
    const user = userEvent.setup();
    renderMeta(makeRun());
    await user.tab();
    expect(screen.getByTestId("run-summary-details")).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(await screen.findByTestId("run-details-popover")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("run-details-popover")).toBeNull());
    expect(screen.getByTestId("run-summary-details")).toHaveFocus();
  });
});
