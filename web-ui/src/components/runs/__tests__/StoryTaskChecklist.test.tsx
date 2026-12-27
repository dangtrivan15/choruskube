import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/__tests__/test-utils";
import StoryTaskChecklist from "../StoryTaskChecklist";
import type { StoryRunTaskResponse, StoryTaskState } from "@/lib/types";

vi.mock("@/hooks/useStoryRuns", () => ({ useRunStoryTasks: vi.fn() }));

import { useRunStoryTasks } from "@/hooks/useStoryRuns";

const mockUse = useRunStoryTasks as ReturnType<typeof vi.fn>;

function mockTasks(data: StoryRunTaskResponse[] | undefined, isLoading = false, isError = false) {
  mockUse.mockReturnValue({ data, isLoading, isError, refetch: vi.fn() });
}

function row(state: StoryTaskState, overrides: Partial<StoryRunTaskResponse> = {}): StoryRunTaskResponse {
  return {
    taskId: `t-${state}`,
    title: `Task ${state}`,
    state,
    note: null,
    updatedAt: "2026-12-12T00:00:00Z",
    branches: [],
    ...overrides,
  };
}

describe("StoryTaskChecklist", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows each Task's run state and branch", () => {
    mockTasks([
      row("merged", {
        taskId: "t1",
        title: "Add login",
        branches: [{ repo: "web", branch: "story/x/t1", sha: "abcdef0123" }],
      }),
    ]);
    renderWithProviders(<StoryTaskChecklist runId="r1" />);
    expect(screen.getByTestId("story-task-row")).toHaveAttribute("data-state", "merged");
    expect(screen.getByTestId("story-task-row")).toHaveAttribute("data-task-id", "t1");
    expect(screen.getByTestId("story-task-branch")).toHaveTextContent("web: story/x/t1 @ abcdef0");
    expect(screen.getByRole("link", { name: "Add login" })).toHaveAttribute("href", "/tasks/t1");
  });

  it("shows a Task's note", () => {
    mockTasks([row("built", { note: "waiting on review" })]);
    renderWithProviders(<StoryTaskChecklist runId="r1" />);
    expect(screen.getByText("waiting on review")).toBeInTheDocument();
  });

  it("shows an error line, not a skeleton, when the fetch failed", () => {
    mockTasks(undefined, false, true);
    renderWithProviders(<StoryTaskChecklist runId="r1" />);
    expect(screen.getByTestId("story-task-checklist-error")).toHaveTextContent("Failed to load");
    expect(screen.queryByTestId("story-task-checklist-loading")).toBeNull();
  });

  it("announces the failure as an alert with a Retry", () => {
    mockTasks(undefined, false, true);
    renderWithProviders(<StoryTaskChecklist runId="r1" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Failed to load the Story's Tasks.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("explains an empty set", () => {
    mockTasks([]);
    renderWithProviders(<StoryTaskChecklist runId="r1" />);
    expect(screen.getByTestId("story-task-checklist-empty")).toHaveTextContent(
      "The run's Tasks are fixed when the plan is approved.",
    );
  });

  it("shows a skeleton while loading", () => {
    mockTasks(undefined, true);
    renderWithProviders(<StoryTaskChecklist runId="r1" />);
    expect(screen.getByTestId("story-task-checklist-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("story-task-checklist-empty")).toBeNull();
  });
});
