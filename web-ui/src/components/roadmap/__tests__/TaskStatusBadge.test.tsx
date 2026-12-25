import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import TaskStatusBadge from "@/components/roadmap/TaskStatusBadge";

describe("TaskStatusBadge", () => {
  it("renders the bare status", () => {
    render(<TaskStatusBadge status="backlog" />);
    expect(screen.getByText("backlog")).toBeInTheDocument();
  });

  it.each([
    ["done", "done"],
    ["cancelled", "cancelled"],
  ])("renders %s as %s", (status, text) => {
    render(<TaskStatusBadge status={status} />);
    expect(screen.getByText(text)).toBeInTheDocument();
  });
});
