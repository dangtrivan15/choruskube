import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import StoryTaskBlockerCallout from "../StoryTaskBlockerCallout";

const blk = { taskId: "t1", title: "Kept Task", blockingType: "task" as const, blockingId: "x1", blockingTitle: "Outside work" };

describe("StoryTaskBlockerCallout", () => {
  it("warns that the approval ends the run blocked, naming each blocker", () => {
    render(
      <StoryTaskBlockerCallout
        blockers={[blk, { ...blk, taskId: null, title: null, blockingType: "story", blockingTitle: null }]}
      />
    );
    expect(screen.getByTestId("gate-story-task-blockers")).toHaveTextContent(
      "This approval ends the run blocked; the left-out Tasks are still deleted"
    );
    const items = screen.getAllByTestId("gate-story-task-blocker");
    expect(items[0]).toHaveTextContent("Kept Task waits on task Outside work");
    expect(items[1]).toHaveTextContent("This Story waits on story x1");
    expect(screen.getByText("Dependencies you add by editing the breakdown are not counted.")).toBeInTheDocument();
  });

  it("renders nothing for an empty or absent list", () => {
    const { container } = render(
      <>
        <StoryTaskBlockerCallout blockers={[]} />
        <StoryTaskBlockerCallout blockers={null} />
        <StoryTaskBlockerCallout blockers={undefined} />
      </>
    );
    expect(container).toBeEmptyDOMElement();
  });
});
