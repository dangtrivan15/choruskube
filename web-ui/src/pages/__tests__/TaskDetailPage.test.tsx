import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@/lib/api";
import { renderWithProviders } from "@/__tests__/test-utils";
import TaskDetailPage from "@/pages/TaskDetailPage";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import type { PageResponse, RunSummary, TaskResponse } from "@/lib/types";

const mockUseTask = vi.fn();
const mockUseStory = vi.fn();
const mockUseEpic = vi.fn();
const mockUseTaskRuns = vi.fn();
const mockNavigate = vi.fn();
const mockDeleteMutate = vi.fn();
const mockCompleteMutate = vi.fn();
const mockUpdateTaskMutate = vi.fn();
const mockCloseDeliveredMutate = vi.fn();
let mockCloseDeliveredError: unknown = null;
let mockCloseDeliveredPending = false;
let mockCompleteError = false;
let mockDeleteError: unknown = null;
const mockDeleteReset = vi.fn(() => {
  mockDeleteError = null;
});

const allowed = { canRead: true, canOperate: true, canAdmin: true, platformAdmin: true };
let perms = { ...allowed };
let params = { id: "task-1" };

vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perms }));

vi.mock("@/hooks/useTasks", () => ({
  useTask: (id: string) => mockUseTask(id),
  useDeleteTask: () => ({
    mutate: mockDeleteMutate,
    isPending: false,
    isError: mockDeleteError != null,
    error: mockDeleteError,
    reset: mockDeleteReset,
  }),
  useUpdateTask: () => ({
    mutate: mockUpdateTaskMutate,
    isPending: false,
    isError: false,
    error: null,
    reset: vi.fn(),
  }),
  useCompleteTask: () => ({
    mutate: mockCompleteMutate,
    isPending: false,
    isError: mockCompleteError,
    reset: vi.fn(),
  }),
  useCloseTaskAsDelivered: () => ({
    mutate: mockCloseDeliveredMutate,
    isPending: mockCloseDeliveredPending,
    isError: mockCloseDeliveredError != null,
    error: mockCloseDeliveredError,
    reset: vi.fn(),
  }),
}));

vi.mock("@/hooks/useStories", () => ({
  useStory: (id: string | undefined) => mockUseStory(id),
}));

vi.mock("@/hooks/useEpics", () => ({
  useEpic: (id: string | undefined) => mockUseEpic(id),
}));

vi.mock("@/hooks/useTaskRuns", () => ({
  useTaskRuns: (id: string, p: unknown) => mockUseTaskRuns(id, p),
}));

vi.mock("@/hooks/useRoadmapSubscription", () => ({
  useRoadmapSubscription: vi.fn(),
}));

vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return {
    ...actual,
    useParams: () => params,
    useNavigate: () => mockNavigate,
  };
});

beforeEach(() => {
  // Input modality is module state: a key pressed in an earlier test would make this page enter "instant".
  fireEvent.pointerDown(document);
  perms = { ...allowed };
  params = { id: "task-1" };
  mockUseTask.mockReset();
  mockUseStory.mockReset();
  mockUseEpic.mockReset();
  mockUseTaskRuns.mockReset();
  mockNavigate.mockReset();
  mockDeleteMutate.mockReset();
  mockCompleteMutate.mockReset();
  mockUpdateTaskMutate.mockReset();
  mockCloseDeliveredMutate.mockReset();
  mockCloseDeliveredError = null;
  mockCloseDeliveredPending = false;
  mockCompleteError = false;
  mockDeleteError = null;
  mockDeleteReset.mockClear();
  mockUseTaskRuns.mockReturnValue({ data: undefined, isLoading: false });
  mockUseStory.mockReturnValue({ data: undefined });
  mockUseEpic.mockReturnValue({ data: undefined });
});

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

function makeRun(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    id: "run-1",
    graphTemplateId: "tpl-1",
    templateName: "Feature Dev",
    name: null,
    status: "completed",
    startedAt: null,
    completedAt: null,
    createdAt: "2026-04-01T00:00:00Z",
    autopilotId: null,
    softwareProject: null,
    storySpecVersion: null,
    ...overrides,
  };
}

function runsPage(content: RunSummary[], totalPages = 1): PageResponse<RunSummary> {
  return {
    content,
    totalElements: content.length,
    totalPages,
    number: 0,
    size: 20,
    first: true,
    last: totalPages <= 1,
    empty: content.length === 0,
  };
}

const PARENT_STORY = { id: "story-1", epicId: "epic-1", title: "Parent story" };
const PARENT_EPIC = { id: "epic-1", title: "Dark mode" };

async function openActions() {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  await user.click(screen.getByTestId("task-actions-menu-trigger"));
  await screen.findByRole("menu");
  return user;
}

describe("TaskDetailPage", () => {
  it("pads the page through a narrow PageShell", () => {
    mockUseTask.mockReturnValue({ data: makeTask(), isLoading: false });
    renderWithProviders(<TaskDetailPage />);
    const shell = screen.getByTestId("task-detail-title").closest('[data-slot="page-shell"]');
    expect(shell).not.toBeNull();
    expect(shell).toHaveClass("max-w-3xl");
  });

  it("renders task title and status", () => {
    mockUseTask.mockReturnValue({ data: makeTask(), isLoading: false });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.getByTestId("task-detail-title")).toHaveTextContent("Implement toggle switch");
    expect(screen.getByTestId("task-detail-title")).toHaveClass("min-w-0");
    expect(screen.getByTestId("task-detail-status")).toHaveTextContent("backlog");
  });

  it("Run History is an h2 section and the title is the page's one h1", () => {
    mockUseTask.mockReturnValue({ data: makeTask(), isLoading: false });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.getByRole("heading", { level: 2, name: "Run History" })).toBeInTheDocument();
    const h1s = screen.getAllByRole("heading", { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0]).toBe(screen.getByTestId("task-detail-title"));
  });

  it("keeps the roadmap subscription mounted so the run note follows the run", () => {
    mockUseTask.mockReturnValue({ data: makeTask(), isLoading: false });
    renderWithProviders(<TaskDetailPage />);
    expect(useRoadmapSubscription).toHaveBeenCalled();
  });

  it("renders the Task LevelBadge", () => {
    mockUseTask.mockReturnValue({ data: makeTask(), isLoading: false });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.getByTestId("level-badge-task")).toHaveTextContent("Task");
  });

  it("the trail names the Roadmap, the Epic and the Story, and the Story is the way back", () => {
    mockUseTask.mockReturnValue({ data: makeTask(), isLoading: false });
    mockUseStory.mockReturnValue({ data: PARENT_STORY });
    mockUseEpic.mockReturnValue({ data: PARENT_EPIC });
    renderWithProviders(<TaskDetailPage />);
    expect(mockUseStory).toHaveBeenCalledWith("story-1");
    expect(mockUseEpic).toHaveBeenCalledWith("epic-1");
    expect(screen.getByTestId("roadmap-breadcrumb-roadmap")).toHaveAttribute("href", "/roadmap");
    const epic = screen.getByTestId("roadmap-breadcrumb-epic");
    expect(epic).toHaveTextContent("Dark mode");
    expect(epic).toHaveAttribute("href", "/roadmap/epics/epic-1");
    const story = screen.getByTestId("roadmap-breadcrumb-story");
    expect(story).toHaveTextContent("Parent story");
    expect(story).toHaveAttribute("href", "/roadmap/epics/epic-1/stories/story-1");
    expect(document.querySelector('[data-slot="page-header-breadcrumb"]')).toContainElement(story);
    expect(screen.queryByRole("link", { name: /Back to Story/ })).not.toBeInTheDocument();
  });

  it("while its parents load the trail is the Roadmap alone", () => {
    mockUseTask.mockReturnValue({ data: makeTask(), isLoading: false });
    const { rerender } = renderWithProviders(<TaskDetailPage />);
    expect(screen.getByTestId("roadmap-breadcrumb-roadmap")).toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-breadcrumb-story")).not.toBeInTheDocument();

    // The Story has loaded and its Epic has not.
    mockUseStory.mockReturnValue({ data: PARENT_STORY });
    rerender(<TaskDetailPage />);
    expect(screen.getByTestId("roadmap-breadcrumb-roadmap")).toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-breadcrumb-story")).not.toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-breadcrumb-epic")).not.toBeInTheDocument();
  });

  it("the meta line holds the Task's state, its run fact linked with no leading dot", () => {
    mockUseTask.mockReturnValue({
      data: makeTask({ storyRun: { runId: "r1234567-x", state: "planned" } }),
      isLoading: false,
    });
    renderWithProviders(<TaskDetailPage />);
    const meta = screen.getByTestId("task-detail-meta");
    expect(document.querySelector('[data-slot="page-header-meta"]')).toContainElement(meta);
    const items = within(meta)
      .getAllByRole("listitem")
      .map((li) => li.textContent!.replace("·", "").trim());
    expect(items).toHaveLength(4);
    expect(items.slice(0, 3)).toEqual(["Task", "backlog", "planned in run r1234567"]);
    expect(items[3]).toMatch(/^created /);

    const state = screen.getByTestId("task-run-state");
    expect(state.textContent).toBe("planned in run r1234567");
    const link = within(state).getByRole("link", { name: "run r1234567" });
    expect(link).toHaveAttribute("href", "/runs/r1234567-x");
    expect(link).toHaveClass("underline");
    expect(screen.getAllByTestId("task-run-state")).toHaveLength(1);
  });

  it("the fields show the Task's priority and project once, without an outline", () => {
    mockUseTask.mockReturnValue({ data: makeTask(), isLoading: false });
    renderWithProviders(<TaskDetailPage />);
    const fields = screen.getByTestId("task-detail-properties");
    expect(within(fields).getByTestId("task-detail-priority-badge")).toHaveTextContent("Medium");
    expect(within(fields).getAllByText("Medium")).toHaveLength(1);
    const chip = screen.getByTestId("task-software-project-chip");
    expect(fields).toContainElement(chip);
    expect(chip).toHaveTextContent("backend-api");
    expect(chip).not.toHaveClass("border");
    expect(screen.getAllByText("backend-api")).toHaveLength(1);
  });

  it("offers no Start and points to the Story", () => {
    mockUseTask.mockReturnValue({ data: makeTask({ status: "backlog" }), isLoading: false });
    mockUseStory.mockReturnValue({ data: { id: "s1", epicId: "e1" } });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.queryByTestId("task-start-button")).toBeNull();
    expect(screen.queryByTestId("task-design-story-button")).toBeNull();
    expect(within(screen.getByTestId("task-runs-with-story")).getByRole("link", { name: "Story" })).toHaveAttribute(
      "href",
      "/roadmap/epics/e1/stories/s1",
    );
  });

  it("says a backlog Task joins the Story's next run while the Story's run is live", () => {
    mockUseTask.mockReturnValue({ data: makeTask({ status: "backlog" }), isLoading: false });
    mockUseStory.mockReturnValue({
      data: { id: "s1", epicId: "e1", latestRun: { id: "r1", status: "running" } },
    });
    renderWithProviders(<TaskDetailPage />);
    const hint = screen.getByTestId("task-runs-with-story");
    expect(hint).toHaveTextContent("This Task joins its Story's next run.");
    expect(within(hint).getByRole("link", { name: "Story" })).toHaveAttribute(
      "href",
      "/roadmap/epics/e1/stories/s1",
    );
  });

  it("a backlog Task's actions menu holds Close as delivered, Edit and Delete", async () => {
    mockUseTask.mockReturnValue({ data: makeTask({ status: "backlog" }), isLoading: false });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.queryByTestId("task-edit-button")).not.toBeInTheDocument();
    await openActions();
    expect(screen.getByTestId("task-close-delivered-button")).toHaveTextContent("Close as delivered…");
    expect(screen.getByTestId("task-edit-button")).toHaveTextContent("Edit…");
    expect(screen.getByTestId("task-delete-button")).toHaveTextContent("Delete…");
  });

  it("a Task with nothing to offer shows no actions menu", () => {
    mockUseTask.mockReturnValue({
      data: makeTask({ status: "in_progress", latestRunStatus: "running" }),
      isLoading: false,
    });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.queryByTestId("task-actions-menu-trigger")).not.toBeInTheDocument();
  });

  it("a viewer is offered neither Complete nor an actions menu", () => {
    perms.canOperate = false;
    perms.canAdmin = false;
    mockUseTask.mockReturnValue({ data: makeTask({ status: "backlog" }), isLoading: false });
    const { rerender } = renderWithProviders(<TaskDetailPage />);
    expect(screen.queryByTestId("task-actions-menu-trigger")).not.toBeInTheDocument();

    mockUseTask.mockReturnValue({
      data: makeTask({ status: "in_progress", latestRunStatus: "completed" }),
      isLoading: false,
    });
    rerender(<TaskDetailPage />);
    expect(screen.queryByTestId("task-complete-button")).not.toBeInTheDocument();
    expect(screen.queryByTestId("task-actions-menu-trigger")).not.toBeInTheDocument();
  });

  describe("delete confirmation", () => {
    async function openDelete() {
      mockUseTask.mockReturnValue({ data: makeTask({ status: "backlog" }), isLoading: false });
      mockUseStory.mockReturnValue({ data: PARENT_STORY });
      renderWithProviders(<TaskDetailPage />);
      const user = await openActions();
      await user.click(screen.getByTestId("task-delete-button"));
      return user;
    }

    it("confirms with the delete-task-confirm test id and deletes", async () => {
      const user = await openDelete();
      expect(within(screen.getByRole("dialog")).getByTestId("delete-task-confirm")).toHaveTextContent(
        "Delete",
      );
      await user.click(screen.getByTestId("delete-task-confirm"));
      expect(mockDeleteMutate).toHaveBeenCalled();
    });

    it("deleting a Task goes to its Story", async () => {
      mockDeleteMutate.mockImplementation((_id: string, options?: { onSuccess?: () => void }) =>
        options?.onSuccess?.(),
      );
      const user = await openDelete();
      await user.click(screen.getByTestId("delete-task-confirm"));
      expect(mockDeleteMutate).toHaveBeenCalledWith("task-1", expect.anything());
      expect(mockNavigate).toHaveBeenCalledWith("/roadmap/epics/epic-1/stories/story-1");
    });

    it("shows the server's message in a role=alert and clears it on reopen after Cancel", async () => {
      mockDeleteError = new ApiError(409, "Task is referenced by a run.");
      const user = await openDelete();
      expect(await screen.findByRole("alert")).toHaveTextContent("Task is referenced by a run.");

      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(mockDeleteReset).toHaveBeenCalled();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      await openActions();
      await user.click(screen.getByTestId("task-delete-button"));
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("falls back to the fixed text when the error carries no message, and resets on Escape", async () => {
      mockDeleteError = new Error("boom");
      const user = await openDelete();
      expect(await screen.findByRole("alert")).toHaveTextContent("Failed to delete.");

      await user.keyboard("{Escape}");
      expect(mockDeleteReset).toHaveBeenCalled();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      await openActions();
      await user.click(screen.getByTestId("task-delete-button"));
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });

  it("does not point to the Story for a planned Task, whose run note links the run", () => {
    mockUseTask.mockReturnValue({
      data: makeTask({ status: "backlog", storyRun: { runId: "r1234567-x", state: "planned" } }),
      isLoading: false,
    });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.queryByTestId("task-runs-with-story")).toBeNull();
  });

  it("offers no Restart after a failed run", () => {
    mockUseTask.mockReturnValue({
      data: makeTask({ status: "in_progress", latestRunStatus: "failed" }),
      isLoading: false,
    });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.queryByTestId("task-restart-button")).toBeNull();
  });

  it("hides the Edit button once a task has left backlog", () => {
    mockUseTask.mockReturnValue({ data: makeTask({ status: "in_progress" }), isLoading: false });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.queryByTestId("task-actions-menu-trigger")).not.toBeInTheDocument();
  });

  it("hides the Edit button for a done task", () => {
    mockUseTask.mockReturnValue({
      data: makeTask({ status: "done", latestRunStatus: "completed" }),
      isLoading: false,
    });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.queryByTestId("task-actions-menu-trigger")).not.toBeInTheDocument();
  });

  it("clicking Edit opens the Edit Task dialog pre-populated from the task", async () => {
    mockUseTask.mockReturnValue({ data: makeTask({ status: "backlog" }), isLoading: false });
    renderWithProviders(<TaskDetailPage />);

    const user = await openActions();
    await user.click(screen.getByTestId("task-edit-button"));

    expect(screen.getByTestId("edit-task-title")).toHaveValue("Implement toggle switch");
  });

  it("Complete is offered only when it can act", () => {
    mockUseTask.mockReturnValue({
      data: makeTask({ status: "in_progress", latestRunStatus: "running" }),
      isLoading: false,
    });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.queryByTestId("task-complete-button")).not.toBeInTheDocument();
    expect(screen.queryByTestId("task-restart-button")).not.toBeInTheDocument();
  });

  it("Complete sits on the title row when the run has completed", async () => {
    mockUseTask.mockReturnValue({
      data: makeTask({ status: "in_progress", latestRunStatus: "completed" }),
      isLoading: false,
    });
    renderWithProviders(<TaskDetailPage />);
    const complete = screen.getByTestId("task-complete-button");
    expect(complete).toBeEnabled();
    expect(document.querySelector('[data-slot="page-header-row"]')).toContainElement(complete);
    await userEvent.click(complete);
    expect(mockCompleteMutate).toHaveBeenCalledWith("task-1");
  });

  it("a failed Complete says so under the header, before the fields", () => {
    mockCompleteError = true;
    mockUseTask.mockReturnValue({
      data: makeTask({ status: "in_progress", latestRunStatus: "completed" }),
      isLoading: false,
    });
    renderWithProviders(<TaskDetailPage />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Failed to complete.");
    expect(
      alert.compareDocumentPosition(screen.getByTestId("task-detail-properties")) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("with nothing to say the page goes from its header straight to its fields", () => {
    mockUseTask.mockReturnValue({
      data: makeTask({ status: "in_progress", latestRunStatus: "running" }),
      isLoading: false,
    });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.getByTestId("task-detail-properties").previousElementSibling).toHaveAttribute(
      "data-slot",
      "page-header",
    );
  });

  it("renders run history from useTaskRuns", () => {
    mockUseTask.mockReturnValue({ data: makeTask(), isLoading: false });
    mockUseTaskRuns.mockReturnValue({ data: runsPage([makeRun()]), isLoading: false });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.getByTestId("task-run-history-list")).toBeInTheDocument();
    expect(screen.getAllByTestId("task-run-history-item")).toHaveLength(1);
  });

  it("the run history pages with the server", async () => {
    mockUseTask.mockReturnValue({ data: makeTask(), isLoading: false });
    mockUseTaskRuns.mockReturnValue({ data: runsPage([makeRun()], 2), isLoading: false });
    renderWithProviders(<TaskDetailPage />);
    expect(mockUseTaskRuns).toHaveBeenNthCalledWith(1, "task-1", { page: 0, size: 20 });
    expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(mockUseTaskRuns).toHaveBeenLastCalledWith("task-1", { page: 1, size: 20 });
  });

  it("says the run history failed to load instead of showing the empty copy, and retries", async () => {
    const refetch = vi.fn();
    mockUseTask.mockReturnValue({ data: makeTask(), isLoading: false });
    mockUseTaskRuns.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch });
    renderWithProviders(<TaskDetailPage />);
    const history = screen.getByTestId("task-run-history-list");
    expect(within(history).getByRole("alert")).toHaveTextContent("Failed to load the run history.");
    expect(within(history).queryByText(/No runs yet/)).toBeNull();
    await userEvent.click(within(history).getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledOnce();
  });

  // --- States, enter and route key ---

  it("a failed load says so with Retry under a heading, never an endless skeleton", async () => {
    const refetch = vi.fn();
    mockUseTask.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("x"),
      refetch,
    });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Task" })).toBeInTheDocument();
    expect(screen.getByTestId("task-load-error")).toHaveTextContent("Failed to load this Task.");
    expect(screen.getByTestId("roadmap-breadcrumb-roadmap")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalled();
  });

  it("a missing Task says it was not found, under the trail", () => {
    mockUseTask.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new ApiError(404, null),
      refetch: vi.fn(),
    });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.getByTestId("task-not-found")).toHaveTextContent("Task not found");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByTestId("roadmap-breadcrumb-roadmap")).toBeInTheDocument();
  });

  it("loading then loaded keeps one mounted page", () => {
    mockUseTask.mockReturnValue({ data: undefined, isLoading: true });
    const { rerender } = renderWithProviders(<TaskDetailPage />);
    const shell = document.querySelector('[data-slot="page-shell"]')!;
    expect(shell).toHaveAttribute("data-page-enter", "rise");
    expect(screen.queryByRole("heading")).toBeNull();
    mockUseTask.mockReturnValue({ data: makeTask(), isLoading: false });
    rerender(<TaskDetailPage />);
    expect(document.querySelector('[data-slot="page-shell"]')).toBe(shell);
    expect(shell).toHaveAttribute("data-page-enter", "rise");
    expect(screen.getByTestId("task-detail-title")).toBeInTheDocument();
  });

  it("the page rises: the header at 0, then attention, fields, description and run history", () => {
    mockUseTask.mockReturnValue({ data: makeTask({ status: "backlog" }), isLoading: false });
    renderWithProviders(<TaskDetailPage />);
    const enter = (el: Element | null) => (el as HTMLElement).style.getPropertyValue("--enter-i");
    expect(enter(document.querySelector('[data-slot="page-header"]'))).toBe("0");
    expect(enter(screen.getByTestId("task-runs-with-story").parentElement)).toBe("1");
    expect(enter(screen.getByTestId("task-detail-properties"))).toBe("2");
    expect(enter(screen.getByTestId("task-detail-description"))).toBe("3");
    expect(enter(screen.getByRole("heading", { level: 2, name: "Run History" }).closest("section"))).toBe("4");
  });

  it("opening another Task starts it fresh", async () => {
    mockUseTask.mockReturnValue({ data: makeTask(), isLoading: false });
    mockUseTaskRuns.mockReturnValue({ data: runsPage([makeRun()], 2), isLoading: false });
    const { rerender } = renderWithProviders(<TaskDetailPage />);
    await userEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(mockUseTaskRuns).toHaveBeenLastCalledWith("task-1", { page: 1, size: 20 });
    params = { id: "task-2" };
    mockUseTask.mockReturnValue({ data: makeTask({ id: "task-2" }), isLoading: false });
    rerender(<TaskDetailPage />);
    expect(mockUseTaskRuns).toHaveBeenLastCalledWith("task-2", { page: 0, size: 20 });
  });

  it("a heading in the description sits under the Description h2", () => {
    mockUseTask.mockReturnValue({ data: makeTask({ description: "# Scope" }), isLoading: false });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.getByRole("heading", { level: 3, name: "Scope" })).toBeInTheDocument();
  });

  it("the description reads as page text, not a capped box", () => {
    mockUseTask.mockReturnValue({ data: makeTask(), isLoading: false });
    renderWithProviders(<TaskDetailPage />);
    const description = screen.getByTestId("task-detail-description");
    expect(description.querySelector('[data-slot="card"]')).toBeNull();
    expect(description.querySelector('[data-slot="markdown-body"]')).not.toBeNull();
  });

  describe("Close as delivered", () => {
    const MERGED_PR = "https://github.com/acme/backend-api/pull/12";
    const OTHER_PR = "https://github.com/acme/backend-api/pull/13";

    async function openDialog(task: Partial<TaskResponse> = {}) {
      mockUseTask.mockReturnValue({ data: makeTask(task), isLoading: false });
      renderWithProviders(<TaskDetailPage />);
      const user = await openActions();
      await user.click(screen.getByTestId("task-close-delivered-button"));
      expect(screen.getByTestId("task-close-delivered-dialog")).toBeInTheDocument();
      return user;
    }

    it.each([
      ["a backlog Task", { status: "backlog" as const, latestRunStatus: null }],
      ["an in-progress Task whose run completed", { status: "in_progress" as const, latestRunStatus: "completed" }],
      ["an in-progress Task whose run failed", { status: "in_progress" as const, latestRunStatus: "failed" }],
      ["an in-progress Task whose run was cancelled", { status: "in_progress" as const, latestRunStatus: "cancelled" }],
    ])("is offered for %s", async (_label, overrides) => {
      mockUseTask.mockReturnValue({ data: makeTask(overrides), isLoading: false });
      renderWithProviders(<TaskDetailPage />);
      await openActions();
      expect(screen.getByTestId("task-close-delivered-button")).toBeInTheDocument();
    });

    it("links the run and hides Close as delivered for a planned Task in a run", async () => {
      mockUseTask.mockReturnValue({
        data: makeTask({ status: "backlog", storyRun: { runId: "r1234567-x", state: "planned" } }),
        isLoading: false,
      });
      renderWithProviders(<TaskDetailPage />);
      expect(screen.getByRole("link", { name: "run r1234567" })).toHaveAttribute("href", "/runs/r1234567-x");
      await openActions();
      expect(screen.getByTestId("task-edit-button")).toBeInTheDocument();
      expect(screen.queryByTestId("task-close-delivered-button")).not.toBeInTheDocument();
    });

    it.each([
      ["a done Task", { status: "done" as const, latestRunStatus: "completed" }],
      ["an in-progress Task whose run is still running", { status: "in_progress" as const, latestRunStatus: "running" }],
      ["an in-progress Task whose run awaits a decision", { status: "in_progress" as const, latestRunStatus: "awaiting_human" }],
      ["an in-progress Task with no run status yet", { status: "in_progress" as const, latestRunStatus: null }],
    ])("is not offered for %s", (_label, overrides) => {
      mockUseTask.mockReturnValue({ data: makeTask(overrides), isLoading: false });
      renderWithProviders(<TaskDetailPage />);
      // None of these states offers Edit or Delete either, so there is no menu at all.
      expect(screen.queryByTestId("task-actions-menu-trigger")).not.toBeInTheDocument();
    });

    it("explains what the check does", async () => {
      await openDialog();
      expect(screen.getByTestId("task-close-delivered-dialog")).toHaveTextContent(
        "checks that each pull request is merged into its repository’s default branch, then marks the Task done"
      );
    });

    it("keeps submit disabled until there is a pull request URL and a non-blank note", async () => {
      const user = await openDialog();
      const submit = screen.getByTestId("task-close-delivered-submit");
      expect(submit).toBeDisabled();

      await user.type(screen.getByTestId("task-close-delivered-prs"), "  {Enter}");
      await user.type(screen.getByTestId("task-close-delivered-note"), "Shipped in the hotfix train");
      expect(submit).toBeDisabled();

      await user.type(screen.getByTestId("task-close-delivered-prs"), MERGED_PR);
      expect(submit).toBeEnabled();

      await user.clear(screen.getByTestId("task-close-delivered-note"));
      await user.type(screen.getByTestId("task-close-delivered-note"), "   ");
      expect(submit).toBeDisabled();
    });

    it("keeps submit disabled while the request is pending", async () => {
      mockCloseDeliveredPending = true;
      const user = await openDialog();
      await user.type(screen.getByTestId("task-close-delivered-prs"), MERGED_PR);
      await user.type(screen.getByTestId("task-close-delivered-note"), "Shipped elsewhere");
      expect(screen.getByTestId("task-close-delivered-submit")).toBeDisabled();
    });

    it("sends one trimmed URL per non-blank line and the trimmed note", async () => {
      const user = await openDialog({ status: "in_progress", latestRunStatus: "failed" });
      await user.type(
        screen.getByTestId("task-close-delivered-prs"),
        `  ${MERGED_PR}  {Enter}{Enter}   {Enter}${OTHER_PR}{Enter}`
      );
      await user.type(screen.getByTestId("task-close-delivered-note"), "  Landed via the release branch  ");
      await user.click(screen.getByTestId("task-close-delivered-submit"));

      expect(mockCloseDeliveredMutate).toHaveBeenCalledTimes(1);
      const [vars] = mockCloseDeliveredMutate.mock.calls[0];
      expect(vars).toEqual({
        id: "task-1",
        body: { pullRequestUrls: [MERGED_PR, OTHER_PR], note: "Landed via the release branch" },
      });
    });

    it("shows the server's refusal inline", async () => {
      const { ApiError } = await import("@/lib/api");
      mockCloseDeliveredError = new ApiError(
        400,
        "https://github.com/other/repo/pull/1 is not a repository of this Task's software project"
      );
      await openDialog();
      expect(screen.getByTestId("task-close-delivered-error")).toHaveTextContent(
        "https://github.com/other/repo/pull/1 is not a repository of this Task's software project"
      );
    });

    it("falls back to a generic message when the refusal has no text", async () => {
      const { ApiError } = await import("@/lib/api");
      mockCloseDeliveredError = new ApiError(500, null);
      await openDialog();
      expect(screen.getByTestId("task-close-delivered-error")).toHaveTextContent(
        "Failed to start the delivery check."
      );
    });

    it("closes the dialog once the check has started", async () => {
      mockCloseDeliveredMutate.mockImplementation(
        (_vars: unknown, options?: { onSuccess?: () => void }) => options?.onSuccess?.()
      );
      const user = await openDialog();
      await user.type(screen.getByTestId("task-close-delivered-prs"), MERGED_PR);
      await user.type(screen.getByTestId("task-close-delivered-note"), "Shipped elsewhere");
      await user.click(screen.getByTestId("task-close-delivered-submit"));

      await waitFor(() => {
        expect(screen.queryByTestId("task-close-delivered-dialog")).not.toBeInTheDocument();
      });
    });

    it("keeps the dialog open when the server refuses", async () => {
      const user = await openDialog();
      await user.type(screen.getByTestId("task-close-delivered-prs"), MERGED_PR);
      await user.type(screen.getByTestId("task-close-delivered-note"), "Shipped elsewhere");
      await user.click(screen.getByTestId("task-close-delivered-submit"));

      expect(mockCloseDeliveredMutate).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("task-close-delivered-dialog")).toBeInTheDocument();
    });
  });
});
