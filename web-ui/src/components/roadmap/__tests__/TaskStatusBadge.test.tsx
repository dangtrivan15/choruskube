import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import TaskStatusBadge from "@/components/roadmap/TaskStatusBadge";

describe("TaskStatusBadge", () => {
  it("adds the run note to the status", () => {
    render(<TaskStatusBadge status="in_progress" storyRun={{ runId: "1a2b3c4d-9", state: "built" }} />);
    expect(screen.getByText("in progress")).toBeInTheDocument();
    expect(screen.getByTestId("task-run-state")).toHaveTextContent("· built in run 1a2b3c4d");
    expect(screen.queryByRole("link")).toBeNull();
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
