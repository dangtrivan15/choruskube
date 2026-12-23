import { describe, it, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import RollOutPrompt from "@/components/roadmap/RollOutPrompt";
import type { WorkItemProgress } from "@/lib/types";

const progress = (totalTasks: number, doneTasks: number): WorkItemProgress => ({
  totalTasks,
  doneTasks,
  startedTasks: doneTasks,
});

describe("RollOutPrompt", () => {
  it("reports the finished count and offers the move", () => {
    renderWithProviders(
      <RollOutPrompt stage="backlog" progress={progress(4, 4)} onRollOut={vi.fn()} />,
    );
    expect(screen.getByTestId("roll-out-prompt")).toHaveTextContent(
      "All 4 tasks are done — not yet rolled out.",
    );
    expect(screen.getByTestId("roll-out-prompt-button")).toBeInTheDocument();
  });

  it("says 'task is' rather than 'tasks are' for a single Task", () => {
    renderWithProviders(
      <RollOutPrompt stage="backlog" progress={progress(1, 1)} onRollOut={vi.fn()} />,
    );
    expect(screen.getByTestId("roll-out-prompt")).toHaveTextContent("All 1 task is done");
  });

  it("calls onRollOut when the button is pressed", async () => {
    const onRollOut = vi.fn();
    renderWithProviders(<RollOutPrompt stage="backlog" progress={progress(2, 2)} onRollOut={onRollOut} />);
    await userEvent.click(screen.getByTestId("roll-out-prompt-button"));
    expect(onRollOut).toHaveBeenCalledOnce();
  });

  it("disables the button while the move is in flight", () => {
    renderWithProviders(
      <RollOutPrompt stage="backlog" progress={progress(2, 2)} pending onRollOut={vi.fn()} />,
    );
    expect(screen.getByTestId("roll-out-prompt-button")).toBeDisabled();
  });

  it("renders nothing once the item is rolled out", () => {
    renderWithProviders(
      <RollOutPrompt stage="rolled_out" progress={progress(2, 2)} onRollOut={vi.fn()} />,
    );
    expect(screen.queryByTestId("roll-out-prompt")).not.toBeInTheDocument();
  });
});
