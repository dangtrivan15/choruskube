import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@/lib/api";
import { renderWithProviders } from "@/__tests__/test-utils";
import TaskDetailPage from "@/pages/TaskDetailPage";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import type { TaskResponse } from "@/lib/types";

const mockUseTask = vi.fn();
const mockUseStory = vi.fn();
const mockUseTaskRuns = vi.fn();
const mockDeleteMutate = vi.fn();
const mockCompleteMutate = vi.fn();
const mockUpdateTaskMutate = vi.fn();
const mockCloseDeliveredMutate = vi.fn();
let mockCloseDeliveredError: unknown = null;
let mockCloseDeliveredPending = false;
let mockDeleteError: unknown = null;
const mockDeleteReset = vi.fn(() => {
  mockDeleteError = null;
});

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
    isError: false,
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

vi.mock("@/hooks/useTaskRuns", () => ({
  useTaskRuns: (id: string) => mockUseTaskRuns(id),
}));

vi.mock("@/hooks/useRoadmapSubscription", () => ({
  useRoadmapSubscription: vi.fn(),
}));

vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return {
    ...actual,
    useParams: () => ({ id: "task-1" }),
    useNavigate: () => vi.fn(),
  };
});

beforeEach(() => {
  mockUseTask.mockReset();
  mockUseStory.mockReset();
  mockUseTaskRuns.mockReset();
  mockDeleteMutate.mockReset();
  mockCompleteMutate.mockReset();
  mockUpdateTaskMutate.mockReset();
  mockCloseDeliveredMutate.mockReset();
  mockCloseDeliveredError = null;
  mockCloseDeliveredPending = false;
  mockDeleteError = null;
  mockDeleteReset.mockClear();
  mockUseTaskRuns.mockReturnValue({ data: undefined, isLoading: false });
  mockUseStory.mockReturnValue({ data: undefined });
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

  it('renders a "Back to Story" link to the parent Story once it resolves', () => {
    mockUseTask.mockReturnValue({ data: makeTask(), isLoading: false });
    mockUseStory.mockReturnValue({
      data: { id: "story-1", epicId: "epic-1", title: "Parent story" },
    });
    renderWithProviders(<TaskDetailPage />);
    const link = screen.getByRole("link", { name: /Back to Story/ });
    expect(link).toHaveAttribute("href", "/roadmap/epics/epic-1/stories/story-1");
  });

  it('falls back the "Back to Story" link to /roadmap while the parent Story is pending', () => {
    mockUseTask.mockReturnValue({ data: makeTask(), isLoading: false });
    mockUseStory.mockReturnValue({ data: undefined });
    renderWithProviders(<TaskDetailPage />);
    const link = screen.getByRole("link", { name: /Back to Story/ });
    expect(link).toHaveAttribute("href", "/roadmap");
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

  it("keeps Edit and Delete for a backlog task", () => {
    mockUseTask.mockReturnValue({ data: makeTask({ status: "backlog" }), isLoading: false });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.getByTestId("task-edit-button")).toBeInTheDocument();
    expect(screen.getByTestId("task-delete-button")).toBeInTheDocument();
  });

  describe("delete confirmation", () => {
    async function openDelete() {
      const user = userEvent.setup();
      mockUseTask.mockReturnValue({ data: makeTask({ status: "backlog" }), isLoading: false });
      renderWithProviders(<TaskDetailPage />);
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

    it("shows the server's message in a role=alert and clears it on reopen after Cancel", async () => {
      mockDeleteError = new ApiError(409, "Task is referenced by a run.");
      const user = await openDelete();
      expect(await screen.findByRole("alert")).toHaveTextContent("Task is referenced by a run.");

      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(mockDeleteReset).toHaveBeenCalled();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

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
    expect(screen.queryByTestId("task-edit-button")).not.toBeInTheDocument();
  });

  it("hides the Edit button for a done task", () => {
    mockUseTask.mockReturnValue({
      data: makeTask({ status: "done", latestRunStatus: "completed" }),
      isLoading: false,
    });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.queryByTestId("task-edit-button")).not.toBeInTheDocument();
  });

  it("clicking Edit opens the Edit Task dialog pre-populated from the task", async () => {
    mockUseTask.mockReturnValue({ data: makeTask({ status: "backlog" }), isLoading: false });
    renderWithProviders(<TaskDetailPage />);

    const user = userEvent.setup();
    await user.click(screen.getByTestId("task-edit-button"));

    expect(screen.getByTestId("edit-task-title")).toHaveValue("Implement toggle switch");
  });

  it("shows a disabled Complete button while the run is not yet terminal-completed", () => {
    mockUseTask.mockReturnValue({
      data: makeTask({ status: "in_progress", latestRunStatus: "running" }),
      isLoading: false,
    });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.getByTestId("task-complete-button")).toBeDisabled();
    expect(screen.queryByTestId("task-restart-button")).not.toBeInTheDocument();
  });

  it("enables Complete once the latest run has completed", () => {
    mockUseTask.mockReturnValue({
      data: makeTask({ status: "in_progress", latestRunStatus: "completed" }),
      isLoading: false,
    });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.getByTestId("task-complete-button")).toBeEnabled();
  });

  it("renders run history from useTaskRuns", () => {
    mockUseTask.mockReturnValue({ data: makeTask(), isLoading: false });
    mockUseTaskRuns.mockReturnValue({
      data: {
        content: [
          {
            id: "run-1",
            graphTemplateId: "tpl-1",
            templateName: "Feature Dev",
            name: null,
            status: "completed",
            startedAt: null,
            completedAt: null,
            createdAt: "2026-04-01T00:00:00Z",
            softwareProject: null,
          },
        ],
        totalElements: 1,
        totalPages: 1,
        number: 0,
        size: 20,
        first: true,
        last: true,
        empty: false,
      },
      isLoading: false,
    });
    renderWithProviders(<TaskDetailPage />);
    expect(screen.getByTestId("task-run-history-list")).toBeInTheDocument();
    expect(screen.getAllByTestId("task-run-history-item")).toHaveLength(1);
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

  describe("Close as delivered", () => {
    const MERGED_PR = "https://github.com/acme/backend-api/pull/12";
    const OTHER_PR = "https://github.com/acme/backend-api/pull/13";

    async function openDialog(task: Partial<TaskResponse> = {}) {
      mockUseTask.mockReturnValue({ data: makeTask(task), isLoading: false });
      renderWithProviders(<TaskDetailPage />);
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      await user.click(screen.getByTestId("task-close-delivered-button"));
      expect(screen.getByTestId("task-close-delivered-dialog")).toBeInTheDocument();
      return user;
    }

    it.each([
      ["a backlog Task", { status: "backlog" as const, latestRunStatus: null }],
      ["an in-progress Task whose run completed", { status: "in_progress" as const, latestRunStatus: "completed" }],
      ["an in-progress Task whose run failed", { status: "in_progress" as const, latestRunStatus: "failed" }],
      ["an in-progress Task whose run was cancelled", { status: "in_progress" as const, latestRunStatus: "cancelled" }],
    ])("is offered for %s", (_label, overrides) => {
      mockUseTask.mockReturnValue({ data: makeTask(overrides), isLoading: false });
      renderWithProviders(<TaskDetailPage />);
      expect(screen.getByTestId("task-close-delivered-button")).toBeEnabled();
    });

    it("links the run and hides Close as delivered for a planned Task in a run", () => {
      mockUseTask.mockReturnValue({
        data: makeTask({ status: "backlog", storyRun: { runId: "r1234567-x", state: "planned" } }),
        isLoading: false,
      });
      renderWithProviders(<TaskDetailPage />);
      expect(screen.getByRole("link", { name: "run r1234567" })).toHaveAttribute("href", "/runs/r1234567-x");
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
      expect(screen.queryByTestId("task-close-delivered-button")).not.toBeInTheDocument();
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
