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

  it("nothing in the warning callout is muted", () => {
    render(
      <StoryTaskDeletionList
        deletions={[
          {
            ...del,
            waiting: [{ dependencyId: "d1", type: "epic", id: "e1", title: "Big Epic", parentType: null, parentId: null, parentTitle: null }],
          },
        ]}
      />
    );
    expect(screen.getByTestId("gate-story-task-deletions").querySelector(".text-muted-foreground")).toBeNull();
  });

  it("names the work outside the Story that waits on a Task, and where it sits", () => {
    render(
      <StoryTaskDeletionList
        deletions={[
          {
            ...del,
            waiting: [
              {
                dependencyId: "d1",
                type: "task",
                id: "w1",
                title: "Elsewhere",
                parentType: "story",
                parentId: "s2",
                parentTitle: "Another Story",
              },
              { dependencyId: "d2", type: "epic", id: "e1", title: "Big Epic", parentType: null, parentId: null, parentTitle: null },
            ],
          },
        ]}
      />
    );
    const waiters = screen.getAllByTestId("gate-story-task-waiter");
    expect(waiters.map((w) => w.textContent)).toEqual(["Task 'Elsewhere' in Story 'Another Story'", "Epic 'Big Epic'"]);
    expect(waiters[0]).toHaveAttribute("data-item-id", "w1");
  });

  it("shows no waiting list for a Task nothing outside waits on, or from an API that sends none", () => {
    render(<StoryTaskDeletionList deletions={[{ ...del, waiting: [] }, { ...del, taskId: "t2" }]} />);
    expect(screen.queryByTestId("gate-story-task-waiters")).toBeNull();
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
