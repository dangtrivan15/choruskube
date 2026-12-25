import { describe, it, expect } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import TaskBoardCard from "@/components/roadmap/TaskBoardCard";
import type { TaskResponse } from "@/lib/types";

function makeTask(overrides: Partial<TaskResponse> = {}): TaskResponse {
  return {
    id: "task-1",
    storyId: "story-1",
    title: "Implement dark mode toggle",
    description: "Add a toggle control",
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

describe("TaskBoardCard", () => {
  it("the column says the status, so the card does not", () => {
    renderWithProviders(
      <TaskBoardCard task={makeTask({ title: "Implement dark mode toggle", status: "in_progress" })} />
    );
    expect(screen.getByTestId("task-board-card-title")).toHaveTextContent(
      "Implement dark mode toggle"
    );
    expect(screen.getByTestId("task-board-card-status")).toBeInTheDocument();
    expect(screen.getByTestId("task-board-card")).not.toHaveTextContent(/in[ _]progress/i);
  });

  it("the card's facts sit on one meta line: priority, latest run, run state", () => {
    renderWithProviders(
      <TaskBoardCard
        task={makeTask({
          priority: "high",
          latestRunStatus: "completed",
          storyRun: { runId: "r1", state: "started" },
        })}
      />
    );
    const items = within(screen.getByTestId("task-board-card-status")).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(within(items[0]).getByTestId("task-board-card-priority-badge")).toBeInTheDocument();
    expect(within(items[1]).getByTestId("task-board-card-run-status")).toBeInTheDocument();
    expect(within(items[2]).getByTestId("task-run-state")).toBeInTheDocument();
  });

  it("renders the latest run status when present", () => {
    renderWithProviders(<TaskBoardCard task={makeTask({ latestRunStatus: "completed" })} />);
    expect(screen.getByTestId("task-board-card-run-status")).toHaveTextContent("completed");
  });

  it("does not render a run-status badge when latestRunStatus is null", () => {
    renderWithProviders(<TaskBoardCard task={makeTask({ latestRunStatus: null })} />);
    expect(screen.queryByTestId("task-board-card-run-status")).not.toBeInTheDocument();
  });

  it("does not render a readiness badge even when readiness is BLOCKED", () => {
    renderWithProviders(<TaskBoardCard task={makeTask({ readiness: "BLOCKED" })} />);
    expect(screen.queryByText("Blocked")).not.toBeInTheDocument();
  });

  it("title links to the task detail page", () => {
    renderWithProviders(<TaskBoardCard task={makeTask({ id: "task-42" })} />);
    expect(screen.getByTestId("task-board-card-title")).toHaveAttribute("href", "/tasks/task-42");
  });

  it("renders the Task's priority badge", () => {
    renderWithProviders(<TaskBoardCard task={makeTask({ priority: "high" })} />);
    expect(screen.getByTestId("task-board-card-priority-badge")).toHaveTextContent("High");
  });

  it("renders the Medium priority badge for a Task with no explicit priority override", () => {
    renderWithProviders(<TaskBoardCard task={makeTask({ priority: "medium" })} />);
    expect(screen.getByTestId("task-board-card-priority-badge")).toHaveTextContent("Medium");
  });

  it("hovering the title shows the full title", async () => {
    const user = userEvent.setup();
    const task = makeTask({ title: "A very long task title that would otherwise be truncated" });
    renderWithProviders(<TaskBoardCard task={task} />);

    await user.hover(screen.getByTestId("task-board-card-title"));

    await waitFor(() => {
      expect(
        screen.getAllByText("A very long task title that would otherwise be truncated").length,
      ).toBeGreaterThanOrEqual(2);
    });
  });

  it("cannot be dragged while its Task is in a live run's set", () => {
    renderWithProviders(
      <TaskBoardCard task={makeTask({ status: "in_progress", storyRun: { runId: "r1", state: "started" } })} />
    );
    expect(screen.getByTestId("task-board-card")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("task-run-state")).toHaveTextContent("started in run r1");
    expect(screen.getByTestId("task-run-state")).not.toHaveTextContent("·");
  });

  it("can be dragged when its Task is in no run", () => {
    renderWithProviders(<TaskBoardCard task={makeTask()} />);
    expect(screen.getByTestId("task-board-card")).toHaveAttribute("aria-disabled", "false");
  });

  it("lifts when it can be dragged and stays still when it cannot", () => {
    const { unmount } = renderWithProviders(<TaskBoardCard task={makeTask()} />);
    expect(screen.getByTestId("task-board-card").className).toContain("hover-lift");
    unmount();
    renderWithProviders(
      <TaskBoardCard task={makeTask({ status: "in_progress", storyRun: { runId: "r1", state: "started" } })} />
    );
    expect(screen.getByTestId("task-board-card").className).not.toContain("hover-lift");
  });
});
