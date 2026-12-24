import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import StoryBoardCard from "@/components/roadmap/StoryBoardCard";
import type { StoryResponse, TaskResponse } from "@/lib/types";

vi.mock("@/lib/api", () => ({
  api: {
    get: vi.fn(),
    getPage: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

import { api } from "@/lib/api";

const mockApi = api as unknown as {
  get: ReturnType<typeof vi.fn>;
};

function makeStory(overrides: Partial<StoryResponse> = {}): StoryResponse {
  return {
    id: "story-1",
    epicId: "epic-1",
    title: "Dark theme toggle",
    description: "Add a dark theme toggle",
    stage: "backlog",
    priority: "medium",
    targetDate: null,
    readiness: null,
    readyTaskCount: null,
    progress: { totalTasks: 3, doneTasks: 1, startedTasks: 1 },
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
    title: "Implement toggle component",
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

beforeEach(() => {
  vi.clearAllMocks();
});

describe("StoryBoardCard", () => {
  it("renders the title and 'X of Y tasks complete' progress", () => {
    renderWithProviders(<StoryBoardCard story={makeStory()} />);
    expect(screen.getByTestId("story-board-card-title")).toHaveTextContent("Dark theme toggle");
    expect(screen.getByTestId("story-board-card-progress")).toHaveTextContent(
      "1 of 3 tasks complete"
    );
  });

  it("title links to the Story detail page, nested under its Epic", () => {
    renderWithProviders(
      <StoryBoardCard story={makeStory({ id: "story-7", epicId: "epic-3" })} />
    );
    expect(screen.getByTestId("story-board-card-title")).toHaveAttribute(
      "href",
      "/roadmap/epics/epic-3/stories/story-7"
    );
  });

  it("renders the story-board-card testid, draggable via dnd-kit's listeners/attributes", () => {
    renderWithProviders(<StoryBoardCard story={makeStory({ id: "story-42" })} />);
    const card = screen.getByTestId("story-board-card");
    expect(card).toBeInTheDocument();
    expect(card).toHaveAttribute("data-story-id", "story-42");
    // dnd-kit's useDraggable spreads a `tabIndex` from its `attributes` object onto whatever
    // element they're applied to — a lightweight signal (without over-asserting on dnd-kit's
    // internal attribute set) that the card is wired up as a drag source.
    expect(card).toHaveAttribute("tabIndex");
  });

  it("expands with a Button", () => {
    renderWithProviders(<StoryBoardCard story={makeStory()} />);
    expect(screen.getByTestId("story-board-card-expand")).toHaveAttribute("data-slot", "button");
  });

  it("does not fetch tasks until expanded", () => {
    renderWithProviders(<StoryBoardCard story={makeStory()} />);
    expect(mockApi.get).not.toHaveBeenCalled();
    expect(screen.queryByTestId("story-board-card-tasks")).not.toBeInTheDocument();
  });

  it("expanding shows Task rows with their status", async () => {
    mockApi.get.mockResolvedValue([makeTask()]);
    renderWithProviders(<StoryBoardCard story={makeStory()} />);
    const user = userEvent.setup();

    await user.click(screen.getByTestId("story-board-card-expand"));

    await waitFor(() => expect(screen.getByTestId("story-board-card-task")).toBeInTheDocument());
    expect(screen.getByTestId("story-board-card-task")).toHaveTextContent(
      "Implement toggle component"
    );
    expect(screen.getByTestId("story-board-card-task-status")).toHaveTextContent("backlog");
    expect(mockApi.get).toHaveBeenCalledWith("/stories/story-1/tasks");
  });

  it("notes the story run a Task is in", async () => {
    mockApi.get.mockResolvedValue([makeTask({ storyRun: { runId: "1a2b3c4d-9", state: "started" } })]);
    renderWithProviders(<StoryBoardCard story={makeStory()} />);
    await userEvent.setup().click(screen.getByTestId("story-board-card-expand"));
    await waitFor(() =>
      expect(screen.getByTestId("story-board-card-task-run-state")).toHaveTextContent("· started in run 1a2b3c4d")
    );
  });

  it("shows a blocked badge on a Task whose readiness is BLOCKED", async () => {
    mockApi.get.mockResolvedValue([makeTask({ readiness: "BLOCKED" })]);
    renderWithProviders(<StoryBoardCard story={makeStory()} />);
    const user = userEvent.setup();

    await user.click(screen.getByTestId("story-board-card-expand"));

    await waitFor(() =>
      expect(screen.getByTestId("story-board-card-task-blocked")).toBeInTheDocument()
    );
  });

  it("does not show a blocked badge on a Task whose readiness is READY", async () => {
    mockApi.get.mockResolvedValue([makeTask({ readiness: "READY" })]);
    renderWithProviders(<StoryBoardCard story={makeStory()} />);
    const user = userEvent.setup();

    await user.click(screen.getByTestId("story-board-card-expand"));

    await waitFor(() => expect(screen.getByTestId("story-board-card-task")).toBeInTheDocument());
    expect(screen.queryByTestId("story-board-card-task-blocked")).not.toBeInTheDocument();
  });

  it("collapsing hides Tasks, and re-expanding reuses the cached query (fetched once)", async () => {
    mockApi.get.mockResolvedValue([makeTask()]);
    renderWithProviders(<StoryBoardCard story={makeStory()} />);
    const user = userEvent.setup();

    // Expand
    await user.click(screen.getByTestId("story-board-card-expand"));
    await waitFor(() => expect(screen.getByTestId("story-board-card-task")).toBeInTheDocument());
    expect(mockApi.get).toHaveBeenCalledTimes(1);

    // Collapse
    await user.click(screen.getByTestId("story-board-card-expand"));
    expect(screen.queryByTestId("story-board-card-tasks")).not.toBeInTheDocument();

    // Re-expand — no duplicate fetch, cache is reused.
    await user.click(screen.getByTestId("story-board-card-expand"));
    await waitFor(() => expect(screen.getByTestId("story-board-card-task")).toBeInTheDocument());
    expect(mockApi.get).toHaveBeenCalledTimes(1);
  });

  it("hovering the title shows the full title", async () => {
    const user = userEvent.setup();
    const story = makeStory({ title: "A very long story title that would otherwise be truncated" });
    renderWithProviders(<StoryBoardCard story={story} />);

    await user.hover(screen.getByTestId("story-board-card-title"));

    await waitFor(() => {
      expect(
        screen.getAllByText("A very long story title that would otherwise be truncated").length,
      ).toBeGreaterThanOrEqual(2);
    });
  });
});
