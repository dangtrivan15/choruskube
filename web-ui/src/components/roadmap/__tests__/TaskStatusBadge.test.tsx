import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { renderWithProviders } from "@/__tests__/test-utils";
import { storyRunNote } from "@/lib/storyRuns";
import TaskStatusBadge from "@/components/roadmap/TaskStatusBadge";

describe("TaskStatusBadge", () => {
  it("adds the run note to the status", () => {
    render(<TaskStatusBadge status="in_progress" storyRun={{ runId: "1a2b3c4d-9", state: "built" }} />);
    expect(screen.getByText("in progress")).toBeInTheDocument();
    expect(screen.getByTestId("task-run-state")).toHaveTextContent("· built in run 1a2b3c4d");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("links the run on request", () => {
    renderWithProviders(
      <TaskStatusBadge status="in_progress" storyRun={{ runId: "1a2b3c4d-9", state: "merged" }} linkRun />
    );
    expect(screen.getByRole("link", { name: "run 1a2b3c4d" })).toHaveAttribute("href", "/runs/1a2b3c4d-9");
    expect(screen.getByTestId("task-run-state")).toHaveTextContent(
      storyRunNote({ runId: "1a2b3c4d-9", state: "merged" })
    );
  });

  it("renders the bare status when storyRun is absent", () => {
    render(<TaskStatusBadge status="backlog" />);
    expect(screen.getByText("backlog")).toBeInTheDocument();
    expect(screen.queryByTestId("task-run-state")).toBeNull();
  });

  it.each([
    ["done", "done"],
    ["cancelled", "cancelled"],
  ])("renders %s as %s", (status, text) => {
    render(<TaskStatusBadge status={status} />);
    expect(screen.getByText(text)).toBeInTheDocument();
  });
});
