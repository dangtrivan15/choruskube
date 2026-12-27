import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import StoryDetailPage from "@/pages/StoryDetailPage";
import { ApiError } from "@/lib/api";
import type { StoryResponse, TaskResponse } from "@/lib/types";

const mockUseStory = vi.fn();
const mockUseTasks = vi.fn();
const mockDeleteMutate = vi.fn();
const mockStageMutate = vi.fn();
const mockUpdateStoryMutate = vi.fn();
const mockUseEpic = vi.fn();

const allowed = { canRead: true, canOperate: true, canAdmin: true, platformAdmin: true };
let perms = { ...allowed };
let params = { epicId: "epic-1", storyId: "story-1" };

vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perms }));
vi.mock("@/hooks/useEpics", () => ({ useEpic: (id: string | undefined) => mockUseEpic(id) }));

vi.mock("@/hooks/useStories", () => ({
  useStory: (id: string) => mockUseStory(id),
  useUpdateStoryStage: () => ({
    mutate: mockStageMutate,
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
  useDeleteStory: () => ({
    mutate: mockDeleteMutate,
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
  useUpdateStory: () => ({
    mutate: mockUpdateStoryMutate,
    isPending: false,
    isError: false,
    error: null,
    reset: vi.fn(),
  }),
  useUpdateStoryPriority: () => ({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
  useUpdateStoryTargetDate: () => ({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
}));

vi.mock("@/hooks/useTasks", () => ({
  useTasks: (storyId: string) => mockUseTasks(storyId),
  useCreateTask: () => ({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
}));

let runTasks: { state: string }[] | undefined;
vi.mock("@/hooks/useStoryRuns", () => ({
  useRunStoryTasks: () => ({ data: runTasks }),
}));

vi.mock("@/components/roadmap/StoryRunControls", () => ({
  default: ({ story, reasonId, secondary }: { story: StoryResponse; reasonId?: string; secondary?: boolean }) => (
    <button data-testid="story-start-run-button" data-reason-id={reasonId} data-secondary={String(!!secondary)}>
      {story.id}
    </button>
  ),
}));

vi.mock("@/components/roadmap/StoryRunAttention", () => ({
  default: ({ reasonId, style }: { reasonId: string; style?: React.CSSProperties }) => (
    <div data-testid="story-run-attention" data-reason-id={reasonId} style={style} />
  ),
}));

vi.mock("@/components/roadmap/StorySpecPanel", () => ({
  default: ({ story }: { story: StoryResponse }) => (
    <section data-testid="story-spec-panel">spec panel for {story.id}</section>
  ),
}));

vi.mock("@/hooks/useRoadmapSubscription", () => ({
  useRoadmapSubscription: vi.fn(),
}));

vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return {
    ...actual,
    useParams: () => params,
    useNavigate: () => vi.fn(),
  };
});

beforeEach(() => {
  // Input modality is module state: a key pressed in an earlier test would make this page enter "instant".
  fireEvent.pointerDown(document);
  perms = { ...allowed };
  runTasks = undefined;
  params = { epicId: "epic-1", storyId: "story-1" };
  mockUseEpic.mockReset();
  mockUseEpic.mockReturnValue({ data: { id: "epic-1", title: "Dark mode" } });
  mockStageMutate.mockReset();
  mockUseStory.mockReset();
  mockUseTasks.mockReset();
  mockDeleteMutate.mockReset();
  mockUpdateStoryMutate.mockReset();
});

function makeStory(overrides: Partial<StoryResponse> = {}): StoryResponse {
  return {
    id: "story-1",
    epicId: "epic-1",
    title: "Dark theme toggle",
    description: "desc",
    stage: "backlog",
    priority: "medium",
    targetDate: null,
    readiness: null,
    readyTaskCount: null,
    progress: { totalTasks: 2, doneTasks: 1, startedTasks: 1 },
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    specVersion: null,
    specUnderRevision: false,
    openDesignRunId: null,
    ...overrides,
  };
}

function makeTask(overrides: Partial<TaskResponse> = {}): TaskResponse {
  return {
    id: "task-1",
    storyId: "story-1",
    title: "Implement toggle switch",
    description: "desc",
    status: "backlog",
    softwareProject: { id: "r1", type: "git_repo", name: "backend-api" },
    repos: [],
    latestRunId: null,
    latestRunStatus: null,
    readiness: null,
    recentRuns: [],
    totalRunCount: 0,
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    priority: "medium",
    ...overrides,
  };
}

describe("StoryDetailPage", () => {
  it("pads the page through a narrow PageShell", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    const shell = screen.getByTestId("story-detail-title").closest('[data-slot="page-shell"]');
    expect(shell).not.toBeNull();
    expect(shell).toHaveClass("max-w-3xl");
  });

  it("renders story title, stage, and progress", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.getByTestId("story-detail-title")).toHaveTextContent("Dark theme toggle");
    expect(screen.getByTestId("story-detail-title")).toHaveClass("min-w-0");
    expect(screen.getByTestId("story-detail-stage")).toHaveTextContent("backlog");
    expect(screen.getByTestId("story-detail-progress")).toHaveTextContent("1/2 tasks done");
  });

  it("Tasks is an h2 section and the title is the page's one h1", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.getByRole("heading", { level: 2, name: "Tasks" })).toBeInTheDocument();
    const h1s = screen.getAllByRole("heading", { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0]).toBe(screen.getByTestId("story-detail-title"));
  });

  it("the spec follows the Tasks", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);

    const panel = screen.getByTestId("story-spec-panel");
    expect(panel).toHaveTextContent("spec panel for story-1");
    const description = screen.getByTestId("story-detail-description");
    const tasks = screen.getByTestId("task-list");
    expect(description.compareDocumentPosition(tasks) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tasks.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("has no Story level badge, since the breadcrumb names the level", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.queryByTestId("level-badge-story")).toBeNull();
  });

  describe("a run in progress", () => {
    const live = { latestRun: { id: "run-9", status: "running" } };
    const link = () => screen.getByTestId("story-run-live-link");

    function renderLive(overrides: Partial<StoryResponse> = live) {
      mockUseStory.mockReturnValue({ data: makeStory(overrides), isLoading: false });
      mockUseTasks.mockReturnValue({ data: [], isLoading: false });
      renderWithProviders(<StoryDetailPage />);
    }

    it("is one meta link to the run, with how many Tasks merged", () => {
      runTasks = [{ state: "merged" }, { state: "merged" }, { state: "built" }, { state: "planned" }];
      renderLive();

      expect(within(screen.getByTestId("story-detail-meta")).getByTestId("story-run-live-link")).toBe(link());
      expect(link()).toHaveAttribute("href", "/runs/run-9");
      expect(link()).toHaveTextContent("Run in progress · 2 of 4 merged ↗");
    });

    it("keeps the Tasks done count as it is, since a Task closes when its run finishes", () => {
      runTasks = [{ state: "merged" }];
      renderLive({ ...live, progress: { totalTasks: 7, doneTasks: 0, startedTasks: 0 } });

      expect(screen.getByTestId("story-detail-progress")).toHaveTextContent("0/7 tasks done");
    });

    it.each([undefined, []])("says only that it is in progress while the Tasks are not known (%j)", (tasks) => {
      runTasks = tasks;
      renderLive();
      expect(link()).toHaveTextContent(/^Run in progress ↗$/);
    });

    it("counts a run held open by the Story as live", () => {
      runTasks = [{ state: "planned" }];
      renderLive({ openDesignRunId: "run-9", latestRun: { id: "run-9", status: "awaiting_human" } });
      expect(link()).toHaveAttribute("href", "/runs/run-9");
    });

    it("is absent when the latest run has ended", () => {
      renderLive({ latestRun: { id: "run-9", status: "completed" } });
      expect(screen.queryByTestId("story-run-live-link")).toBeNull();
    });

    it("is absent when the Story has no run", () => {
      renderLive({ latestRun: null });
      expect(screen.queryByTestId("story-run-live-link")).toBeNull();
    });
  });

  it("renders the formatted target date when set", () => {
    perms.canOperate = false;
    mockUseStory.mockReturnValue({
      data: makeStory({ targetDate: "2026-08-13" }),
      isLoading: false,
    });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.getByTestId("story-detail-target-date")).toHaveTextContent("Aug 13, 2026");
  });

  it("renders the empty state when no target date is set", () => {
    perms.canOperate = false;
    mockUseStory.mockReturnValue({ data: makeStory({ targetDate: null }), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.getByTestId("story-detail-target-date")).toHaveTextContent("No target date");
  });

  it("the trail names the Roadmap and the Story's own Epic", () => {
    // The route says epic-1; the Story says epic-9, and the trail follows the Story.
    mockUseStory.mockReturnValue({ data: makeStory({ epicId: "epic-9" }), isLoading: false });
    mockUseEpic.mockReturnValue({ data: { id: "epic-9", title: "Dark mode" } });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(mockUseEpic).toHaveBeenCalledWith("epic-9");
    const crumb = screen.getByTestId("roadmap-breadcrumb-epic");
    expect(crumb).toHaveTextContent("Dark mode");
    expect(crumb).toHaveAttribute("href", "/roadmap/epics/epic-9");
    expect(screen.getByTestId("roadmap-breadcrumb-roadmap")).toHaveAttribute("href", "/roadmap");
    expect(document.querySelector('[data-slot="page-header-breadcrumb"]')).toContainElement(crumb);
    expect(screen.queryByRole("link", { name: /Back to Epic/ })).not.toBeInTheDocument();
  });

  it("while the Epic loads the trail is the Roadmap alone", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseEpic.mockReturnValue({ data: undefined });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.getByTestId("roadmap-breadcrumb-roadmap")).toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-breadcrumb-epic")).not.toBeInTheDocument();
  });

  it("the meta line holds the Story's state: stage, progress and created", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    const meta = screen.getByTestId("story-detail-meta");
    expect(document.querySelector('[data-slot="page-header-meta"]')).toContainElement(meta);
    const items = within(meta)
      .getAllByRole("listitem")
      .map((li) => li.textContent!.replace("·", "").trim());
    expect(items).toHaveLength(3);
    expect(items.slice(0, 2)).toEqual(["backlog", "1/2 tasks done"]);
    expect(items[2]).toMatch(/^created /);
    expect(within(meta).queryByText("Medium")).not.toBeInTheDocument();
  });

  it("each field shows once: an operator's value is its control", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.getByTestId("story-detail-priority-select")).toContainElement(
      screen.getByTestId("story-detail-priority-badge"),
    );
    expect(within(screen.getByTestId("story-detail-properties")).getAllByText("Medium")).toHaveLength(1);
    expect(screen.queryByTestId("story-detail-target-date")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Target date")).toBe(screen.getByTestId("story-detail-target-date-input"));
  });

  it("a viewer sees each field as its value, with no control", () => {
    perms.canOperate = false;
    perms.canAdmin = false;
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.getByTestId("story-detail-priority-badge")).toHaveTextContent("Medium");
    expect(screen.queryByTestId("story-detail-priority-select")).not.toBeInTheDocument();
    expect(screen.getByTestId("story-detail-target-date")).toHaveTextContent("No target date");
    expect(screen.queryByTestId("story-detail-target-date-input")).not.toBeInTheDocument();
  });

  it("Start sits on the title row, described by the page's reason", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    const start = screen.getByTestId("story-start-run-button");
    expect(document.querySelector('[data-slot="page-header-row"]')).toContainElement(start);
    const reasonId = screen.getByTestId("story-run-attention").getAttribute("data-reason-id");
    expect(reasonId).toBeTruthy();
    expect(start).toHaveAttribute("data-reason-id", reasonId!);
  });

  it("once every Task is done, Roll out leads and Start follows as the outline action", () => {
    mockUseStory.mockReturnValue({
      data: makeStory({ stage: "in_progress", progress: { totalTasks: 2, doneTasks: 2, startedTasks: 2 } }),
      isLoading: false,
    });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    const rollOut = screen.getByTestId("story-detail-roll-out-button");
    const start = screen.getByTestId("story-start-run-button");
    expect(rollOut.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(start).toHaveAttribute("data-secondary", "true");
  });

  it("with Tasks outstanding, Start is the primary action", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.getByTestId("story-start-run-button")).toHaveAttribute("data-secondary", "false");
  });

  it("what stops the Story sits between the header and its fields", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    const attention = screen.getByTestId("story-run-attention");
    const title = screen.getByTestId("story-detail-title");
    const fields = screen.getByTestId("story-detail-properties");
    expect(title.compareDocumentPosition(attention) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(attention.compareDocumentPosition(fields) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("offers the roll-out move once every Task is done but the board still says otherwise", async () => {
    mockUseStory.mockReturnValue({
      data: makeStory({ stage: "in_progress", progress: { totalTasks: 2, doneTasks: 2, startedTasks: 2 } }),
      isLoading: false,
    });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);

    expect(screen.getByTestId("story-detail-stage")).toHaveTextContent("in progress");
    await userEvent.click(screen.getByTestId("story-detail-roll-out-button"));
    expect(mockStageMutate).toHaveBeenCalledWith({ id: "story-1", stage: "rolled_out" });
  });

  it("does not offer the roll-out move once the story is already rolled out", () => {
    mockUseStory.mockReturnValue({
      data: makeStory({ stage: "rolled_out", progress: { totalTasks: 2, doneTasks: 2, startedTasks: 2 } }),
      isLoading: false,
    });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.queryByTestId("story-detail-roll-out-button")).not.toBeInTheDocument();
  });

  it("Edit and Delete sit in the Story's actions menu while no Task has started", async () => {
    mockUseStory.mockReturnValue({
      data: makeStory({ progress: { totalTasks: 2, doneTasks: 0, startedTasks: 0 } }),
      isLoading: false,
    });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.queryByTestId("story-edit-button")).not.toBeInTheDocument();
    await userEvent.setup({ pointerEventsCheck: 0 }).click(screen.getByTestId("story-actions-menu-trigger"));
    expect(await screen.findByTestId("story-edit-button")).toBeInTheDocument();
    expect(screen.getByTestId("story-delete-button")).toBeInTheDocument();
  });

  it("once a Task has started the Story offers no actions menu", () => {
    mockUseStory.mockReturnValue({
      data: makeStory({ progress: { totalTasks: 2, doneTasks: 0, startedTasks: 1 } }),
      isLoading: false,
    });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.queryByTestId("story-actions-menu-trigger")).not.toBeInTheDocument();
  });

  it("a viewer is offered no actions menu", () => {
    perms.canAdmin = false;
    mockUseStory.mockReturnValue({
      data: makeStory({ progress: { totalTasks: 2, doneTasks: 0, startedTasks: 0 } }),
      isLoading: false,
    });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.queryByTestId("story-actions-menu-trigger")).not.toBeInTheDocument();
  });

  it("clicking Edit opens the Edit Story dialog pre-populated from the story", async () => {
    mockUseStory.mockReturnValue({
      data: makeStory({ progress: { totalTasks: 2, doneTasks: 0, startedTasks: 0 } }),
      isLoading: false,
    });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);

    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByTestId("story-actions-menu-trigger"));
    await user.click(await screen.findByTestId("story-edit-button"));

    expect(screen.getByTestId("edit-story-title")).toHaveValue("Dark theme toggle");
  });

  it("renders the task list with links to each task's detail route", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [makeTask()], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    const item = screen.getByTestId("task-item");
    expect(item).toHaveTextContent("Implement toggle switch");
    expect(item).toHaveAttribute("href", "/tasks/task-1");
  });

  it("shows the Task's priority badge in the task list", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [makeTask({ priority: "high" })], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.getByTestId("task-item-priority-badge")).toHaveTextContent("High");
  });

  it("shows a Blocked badge on a Task row whose readiness is BLOCKED", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [makeTask({ readiness: "BLOCKED" })], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.getByTestId("task-item-readiness-badge")).toHaveTextContent("Blocked");
  });

  it("shows no readiness badge on a Task row whose readiness is READY", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [makeTask({ readiness: "READY" })], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.queryByTestId("task-item-readiness-badge")).not.toBeInTheDocument();
  });

  it("shows no readiness badge on a Task row whose readiness is null", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [makeTask({ readiness: null })], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.queryByTestId("task-item-readiness-badge")).not.toBeInTheDocument();
  });

  it("shows empty state when there are no tasks", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.getByText(/No tasks yet/)).toBeInTheDocument();
  });

  it("renders exactly one task-list-empty with the no-tasks copy", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.getAllByTestId("task-list-empty")).toHaveLength(1);
    expect(screen.getByTestId("task-list-empty")).toHaveTextContent("No tasks yet.");
  });

  it("renders exactly one task-list-empty with the filter copy when filtered to none", async () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [makeTask({ readiness: "BLOCKED" })], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.queryByTestId("task-list-empty")).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByTestId("ready-to-start-toggle"));
    expect(screen.getAllByTestId("task-list-empty")).toHaveLength(1);
    expect(screen.getByTestId("task-list-empty")).toHaveTextContent("No tasks are ready to start.");
  });

  it("says the Tasks failed to load instead of showing the empty copy", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch: vi.fn() });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("Failed to load tasks.");
    expect(screen.queryByTestId("task-list-empty")).not.toBeInTheDocument();
  });

  // --- "Ready to start" filter (client-side, over already-fetched data) ---

  it("toggling the filter hides BLOCKED task rows without re-parameterizing useTasks", async () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({
      data: [
        makeTask({ id: "task-ready", title: "Ready Task", readiness: "READY" }),
        makeTask({ id: "task-blocked", title: "Blocked Task", readiness: "BLOCKED" }),
      ],
      isLoading: false,
    });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.getByText("Blocked Task")).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByTestId("ready-to-start-toggle"));

    expect(screen.queryByText("Blocked Task")).not.toBeInTheDocument();
    expect(screen.getByText("Ready Task")).toBeInTheDocument();
    // The filter is purely local — useTasks must never be called with anything but the
    // storyId, i.e. toggling never fires a new network request.
    mockUseTasks.mock.calls.forEach((call) => expect(call).toEqual(["story-1"]));
  });

  it("toggling the filter hides Tasks that have already left backlog even when they are READY", async () => {
    // Readiness only says "nothing upstream is still open", which a finished Task satisfies
    // trivially — so the status guard is what keeps this list matching the server's own
    // "ready to start" definition (backlog AND READY).
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({
      data: [
        makeTask({ id: "task-backlog", title: "Backlog Task", status: "backlog", readiness: "READY" }),
        makeTask({ id: "task-running", title: "Running Task", status: "in_progress", readiness: "READY" }),
        makeTask({ id: "task-done", title: "Done Task", status: "done", readiness: "READY" }),
      ],
      isLoading: false,
    });
    renderWithProviders(<StoryDetailPage />);

    const user = userEvent.setup();
    await user.click(screen.getByTestId("ready-to-start-toggle"));

    expect(screen.getByText("Backlog Task")).toBeInTheDocument();
    expect(screen.queryByText("Running Task")).not.toBeInTheDocument();
    expect(screen.queryByText("Done Task")).not.toBeInTheDocument();
  });

  it("shows filter-specific empty-state copy when the filter yields zero results despite non-empty task data", async () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [makeTask({ readiness: "BLOCKED" })], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    const user = userEvent.setup();

    expect(screen.queryByText(/No tasks are ready to start/)).not.toBeInTheDocument();

    await user.click(screen.getByTestId("ready-to-start-toggle"));

    expect(screen.getByText(/No tasks are ready to start/)).toBeInTheDocument();
  });

  it("a Task row's facts sit on one meta line, its run fact with no leading dot", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({
      data: [makeTask({ readiness: null, storyRun: { runId: "r1234567-x", state: "started" } })],
      isLoading: false,
    });
    renderWithProviders(<StoryDetailPage />);
    const meta = screen.getByTestId("task-item-meta");
    expect(within(meta).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByTestId("task-run-state").textContent).toBe("started in run r1234567");
  });

  // --- States, enter and route key ---

  it("a failed load says so with Retry under a heading, never an endless skeleton", async () => {
    const refetch = vi.fn();
    mockUseStory.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("x"),
      refetch,
    });
    mockUseTasks.mockReturnValue({ data: undefined, isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Story" })).toBeInTheDocument();
    expect(screen.getByTestId("story-load-error")).toHaveTextContent("Failed to load this Story.");
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalled();
  });

  it("a missing Story says it was not found, under the trail", () => {
    mockUseStory.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new ApiError(404, null),
      refetch: vi.fn(),
    });
    mockUseTasks.mockReturnValue({ data: undefined, isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.getByTestId("story-not-found")).toHaveTextContent("Story not found");
    expect(screen.getByTestId("roadmap-breadcrumb-roadmap")).toBeInTheDocument();
  });

  it("loading then loaded keeps one mounted page", () => {
    mockUseStory.mockReturnValue({ data: undefined, isLoading: true });
    mockUseTasks.mockReturnValue({ data: undefined, isLoading: true });
    const { rerender } = renderWithProviders(<StoryDetailPage />);
    const shell = document.querySelector('[data-slot="page-shell"]')!;
    expect(shell).toHaveAttribute("data-page-enter", "rise");
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    rerender(<StoryDetailPage />);
    expect(document.querySelector('[data-slot="page-shell"]')).toBe(shell);
    expect(shell).toHaveAttribute("data-page-enter", "rise");
    expect(screen.getByTestId("story-detail-title")).toBeInTheDocument();
  });

  it("the page rises: the header at 0, then attention, fields, description, tasks and spec", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    const enter = (el: HTMLElement) => el.style.getPropertyValue("--enter-i");
    expect(enter(screen.getByTestId("story-run-attention"))).toBe("1");
    expect(enter(screen.getByTestId("story-detail-properties"))).toBe("2");
    expect(enter(screen.getByTestId("story-detail-description"))).toBe("3");
    expect(enter(screen.getByTestId("task-list").parentElement!)).toBe("4");
    expect(enter(screen.getByTestId("story-spec-panel").parentElement!)).toBe("5");
  });

  it("opening another Story starts it fresh", async () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [makeTask()], isLoading: false });
    const { rerender } = renderWithProviders(<StoryDetailPage />);
    await userEvent.click(screen.getByTestId("ready-to-start-toggle"));
    expect(screen.getByTestId("ready-to-start-toggle")).toHaveAttribute("aria-pressed", "true");
    params = { epicId: "epic-1", storyId: "story-2" };
    mockUseStory.mockReturnValue({ data: makeStory({ id: "story-2" }), isLoading: false });
    rerender(<StoryDetailPage />);
    expect(screen.getByTestId("ready-to-start-toggle")).toHaveAttribute("aria-pressed", "false");
  });

  it("a heading in the description sits under the Description h2", () => {
    mockUseStory.mockReturnValue({ data: makeStory({ description: "# Scope" }), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    expect(screen.getByRole("heading", { level: 3, name: "Scope" })).toBeInTheDocument();
  });

  it("the description reads as page text, not a capped box", () => {
    mockUseStory.mockReturnValue({ data: makeStory(), isLoading: false });
    mockUseTasks.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<StoryDetailPage />);
    const description = screen.getByTestId("story-detail-description");
    expect(description.querySelector('[data-slot="card"]')).toBeNull();
    expect(description.querySelector('[data-slot="markdown-body"]')).not.toBeNull();
  });
});
