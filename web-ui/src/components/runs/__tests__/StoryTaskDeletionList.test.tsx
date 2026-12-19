import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import StoryTaskDeletionList from "../StoryTaskDeletionList";

const del = { taskId: "t1", title: "Old Task", reason: "not mentioned by the plan" };

describe("StoryTaskDeletionList", () => {
  it("lists each Task with its reason", () => {
    render(<StoryTaskDeletionList deletions={[del]} />);
    expect(screen.getByTestId("gate-story-task-deletions")).toHaveTextContent("Approving deletes these Tasks");
    expect(screen.getByTestId("gate-story-task-deletion")).toHaveTextContent(/Old Task.*not mentioned by the plan/);
    expect(screen.getByTestId("gate-story-task-deletion")).toHaveAttribute("data-task-id", "t1");
  });

  it("renders nothing for an empty or absent list", () => {
    const { container } = render(
      <>
        <StoryTaskDeletionList deletions={[]} />
        <StoryTaskDeletionList deletions={undefined} />
        <StoryTaskDeletionList deletions={null} />
      </>
    );
    expect(container).toBeEmptyDOMElement();
  });
});
