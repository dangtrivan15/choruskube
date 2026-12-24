import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BoardColumn } from "../Board";

const dnd = vi.hoisted(() => ({
  isOver: false,
  setDroppableRef: vi.fn(),
}));
const useDroppable = vi.hoisted(() => vi.fn());

vi.mock("@dnd-kit/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@dnd-kit/core")>();
  return { ...actual, useDroppable };
});

beforeEach(() => {
  dnd.isOver = false;
  dnd.setDroppableRef = vi.fn();
  useDroppable.mockImplementation(() => ({ setNodeRef: dnd.setDroppableRef, isOver: dnd.isOver }));
});

describe("BoardColumn", () => {
  it("names the column root, its count and a level-3 heading", () => {
    render(
      <BoardColumn id="in_progress" title="In Progress" count={2} emptyTitle="No tasks">
        <div>card</div>
      </BoardColumn>,
    );
    expect(screen.getByTestId("board-column-in_progress")).toBeInTheDocument();
    expect(screen.getByTestId("board-column-count-in_progress")).toHaveTextContent("2");
    expect(screen.getByRole("heading", { level: 3, name: "In Progress" })).toBeInTheDocument();
    expect(screen.queryByTestId("board-column-empty-in_progress")).not.toBeInTheDocument();
  });

  it("shows the empty title when the count is 0", () => {
    render(<BoardColumn id="backlog" title="Backlog" count={0} emptyTitle="No epics" />);
    expect(screen.getByTestId("board-column-empty-backlog")).toHaveTextContent("No epics");
  });

  it("renders a caption under the title", () => {
    render(<BoardColumn id="done" title="Done" count={1} caption="Every Task done" emptyTitle="x" />);
    expect(screen.getByTestId("board-column-done-caption")).toHaveTextContent("Every Task done");
  });

  it("passes disabled to the droppable", () => {
    render(<BoardColumn id="done" title="Done" count={0} disabled emptyTitle="x" />);
    expect(useDroppable).toHaveBeenCalledWith({ id: "done", disabled: true });
  });

  it("rings the root, without a border, while a card is over it", () => {
    dnd.isOver = true;
    render(<BoardColumn id="backlog" title="Backlog" count={0} emptyTitle="x" />);
    const cls = screen.getByTestId("board-column-backlog").className;
    expect(cls).toContain("ring-2");
    expect(cls).toContain("ring-inset");
    expect(cls).not.toMatch(/\bborder/);
  });
});
