import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Layers } from "lucide-react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Board, BoardCard, BoardCardExpandButton, BoardCardTitle, BoardColumn, BoardSkeleton } from "../Board";

const dnd = vi.hoisted(() => ({
  isOver: false,
  isDragging: false,
  transform: null as { x: number; y: number; scaleX: number; scaleY: number } | null,
  setDroppableRef: vi.fn(),
  setDraggableRef: vi.fn(),
  setActivatorRef: vi.fn(),
}));
const useDroppable = vi.hoisted(() => vi.fn());
const useDraggable = vi.hoisted(() => vi.fn());

vi.mock("@dnd-kit/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@dnd-kit/core")>();
  return { ...actual, useDroppable, useDraggable };
});

beforeEach(() => {
  dnd.isOver = false;
  dnd.isDragging = false;
  dnd.transform = null;
  dnd.setDroppableRef = vi.fn();
  dnd.setDraggableRef = vi.fn();
  dnd.setActivatorRef = vi.fn();
  useDraggable.mockImplementation(() => ({
    setNodeRef: dnd.setDraggableRef,
    setActivatorNodeRef: dnd.setActivatorRef,
    isDragging: dnd.isDragging,
    transform: dnd.transform,
    listeners: {},
    attributes: { "aria-pressed": dnd.isDragging },
  }));
  useDroppable.mockImplementation(() => ({ setNodeRef: dnd.setDroppableRef, isOver: dnd.isOver }));
});

describe("BoardColumn", () => {
  it("names the column root, its count and a level-2 heading", () => {
    render(
      <BoardColumn id="in_progress" title="In Progress" count={2} emptyTitle="No tasks">
        <div>card</div>
      </BoardColumn>,
    );
    expect(screen.getByTestId("board-column-in_progress")).toBeInTheDocument();
    expect(screen.getByTestId("board-column-count-in_progress")).toHaveTextContent("2");
    expect(screen.getByRole("heading", { level: 2, name: "In Progress" })).toBeInTheDocument();
    expect(screen.queryByTestId("board-column-empty-in_progress")).not.toBeInTheDocument();
  });

  it("names the column in its Show more button, so two columns' buttons differ", () => {
    render(
      <BoardColumn id="backlog" title="Backlog" count={100} emptyTitle="No tasks" more={{ count: 50, loading: false, onShow: vi.fn() }}>
        <div>card</div>
      </BoardColumn>,
    );
    expect(screen.getByRole("button", { name: "Show 50 more in Backlog" })).toBeInTheDocument();
  });

  it("shows the empty title when the count is 0", () => {
    render(<BoardColumn id="backlog" title="Backlog" count={0} emptyTitle="No epics" />);
    expect(screen.getByTestId("board-column-empty-backlog")).toHaveTextContent("No epics");
  });

  it("renders a caption under the title", () => {
    render(<BoardColumn id="done" title="Done" count={1} caption="Every Task done" emptyTitle="x" />);
    expect(screen.getByTestId("board-column-done-caption")).toHaveTextContent("Every Task done");
  });

  it("the count sits on the title's line and the caption below it", () => {
    render(<BoardColumn id="done" title="Done" count={1} caption="Every Task done" emptyTitle="x" />);
    const countLine = screen.getByTestId("board-column-count-done").parentElement!;
    expect(countLine).toContainElement(screen.getByRole("heading", { name: "Done" }));
    expect(countLine).not.toContainElement(screen.getByTestId("board-column-done-caption"));
    expect(countLine.closest('[data-slot="board-column-header"]')).toContainElement(
      screen.getByTestId("board-column-done-caption"),
    );
  });

  it("a column spans the board's two rows as a subgrid", () => {
    render(<BoardColumn id="backlog" title="Backlog" count={0} emptyTitle="x" />);
    const root = screen.getByTestId("board-column-backlog");
    expect(root).toHaveClass("row-span-2", "grid", "grid-rows-subgrid");
    expect(root).not.toHaveClass("flex-1");
  });

  it("cards sit in board-column-cards", () => {
    render(
      <BoardColumn id="backlog" title="Backlog" count={1} emptyTitle="x">
        <div data-testid="a-card">card</div>
      </BoardColumn>,
    );
    const cards = screen.getByTestId("a-card").parentElement!;
    expect(cards).toHaveAttribute("data-slot", "board-column-cards");
    expect(cards).not.toContainElement(screen.getByRole("heading", { name: "Backlog" }));
  });

  it("the cards may shrink below a long title, so it truncates inside its column (guard)", () => {
    render(
      <BoardColumn id="backlog" title="Backlog" count={1} emptyTitle="x">
        <div data-testid="a-card">card</div>
      </BoardColumn>,
    );
    expect(screen.getByTestId("a-card").parentElement).toHaveClass("min-w-0");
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

describe("Board", () => {
  function renderBoard(extra: Partial<React.ComponentProps<typeof Board>> = {}) {
    return render(
      <Board data-testid="board" onDragEnd={vi.fn()} {...extra}>
        <BoardColumn id="backlog" title="Backlog" count={0} emptyTitle="x" />
      </Board>,
    );
  }

  it("Board is a grid of 15rem-minimum columns that scrolls sideways", () => {
    renderBoard();
    const board = screen.getByTestId("board");
    expect(board).toHaveAttribute("data-slot", "board");
    expect(board).toHaveClass("grid", "auto-cols-[minmax(15rem,1fr)]", "grid-flow-col", "overflow-x-auto");
    expect(board).toContainElement(screen.getByTestId("board-column-backlog"));
  });

  it("the board's two rows size the headers to their content and give the cards the rest, growing past it for a tall lane (guard)", () => {
    renderBoard();
    expect(screen.getByTestId("board")).toHaveClass("grid-rows-[auto_minmax(min-content,1fr)]");
  });

  it("BoardSkeleton lays one full-height bar per column on the board's own track", () => {
    renderBoard();
    const boardClasses = [...screen.getByTestId("board").classList];
    render(<BoardSkeleton columns={3} />);
    const skeleton = document.querySelector('[data-slot="board-skeleton"]')!;
    expect(skeleton).toHaveClass(
      "grid",
      "auto-cols-[minmax(15rem,1fr)]",
      "grid-flow-col",
      "gap-x-4",
      "overflow-x-auto",
    );
    expect(boardClasses).toEqual(expect.arrayContaining([...skeleton.classList]));
    const bars = skeleton.querySelectorAll('[data-slot="skeleton"]');
    expect(bars).toHaveLength(3);
    for (const bar of bars) expect(bar).toHaveClass("h-full");
  });

  it("enterIndex rises the board as one", () => {
    renderBoard({ enterIndex: 1 });
    const board = screen.getByTestId("board");
    expect(board).toHaveClass("motion-enter");
    expect(board.style.getPropertyValue("--enter-i")).toBe("1");
    expect(screen.getByTestId("board-column-backlog")).not.toHaveClass("motion-enter");
  });

  it("and nothing rises without it", () => {
    renderBoard();
    const board = screen.getByTestId("board");
    expect(board).not.toHaveClass("motion-enter");
    expect(board.style.getPropertyValue("--enter-i")).toBe("");
  });
});

describe("BoardCard", () => {
  function renderCard(extra: Partial<React.ComponentProps<typeof BoardCard>> = {}) {
    return render(
      <BoardCard dragId="c1" dragData={{ stage: "backlog" }} data-testid="card" {...extra}>
        body
      </BoardCard>,
    );
  }

  it("lifts at rest, with no inline transform", () => {
    renderCard();
    const card = screen.getByTestId("card");
    expect(card.className).toContain("hover-lift");
    expect(card.className).toContain("touch-none");
    expect(card.className).toContain("select-none");
    expect(card.className).not.toContain("opacity-50");
    expect(card.className).not.toContain("z-10");
    expect(card.style.transform).toBe("");
  });

  it("drops the lift and follows the pointer while dragging", () => {
    dnd.isDragging = true;
    dnd.transform = { x: 10, y: 5, scaleX: 1, scaleY: 1 };
    renderCard();
    const card = screen.getByTestId("card");
    expect(card.className).not.toContain("hover-lift");
    expect(card.className).toContain("z-10");
    expect(card.className).toContain("opacity-50");
    expect(card.style.transform).toBe("translate3d(10px, 5px, 0)");
    expect(card).toHaveAttribute("aria-pressed", "true");
  });

  it("does not lift when drag is disabled", () => {
    renderCard({ dragDisabled: true });
    expect(screen.getByTestId("card").className).not.toContain("hover-lift");
    expect(useDraggable).toHaveBeenCalledWith({ id: "c1", data: { stage: "backlog" }, disabled: true });
  });

  it("still receives keydown on the card itself, so a keyboard drag can start", () => {
    const onKeyDown = vi.fn();
    renderCard({ onKeyDown });
    fireEvent.keyDown(screen.getByTestId("card"), { key: "Enter" });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });

  it("the card is its own keyboard activator", () => {
    renderCard();
    expect(dnd.setActivatorRef).toHaveBeenCalledWith(screen.getByTestId("card"));
  });

  it("hands the element to nodeRef and to dnd-kit", () => {
    const nodeRef = vi.fn();
    renderCard({ nodeRef });
    const card = screen.getByTestId("card");
    expect(nodeRef).toHaveBeenCalledWith(card);
    expect(dnd.setDraggableRef).toHaveBeenCalledWith(card);
  });
});

describe("BoardCardTitle", () => {
  it("is a non-draggable link that keeps pointerdown and click off the card", () => {
    const onPointerDown = vi.fn();
    const onClick = vi.fn();
    render(
      <MemoryRouter>
        <div onPointerDown={onPointerDown} onClick={onClick}>
          <BoardCardTitle to="/x" icon={Layers} data-testid="title">
            Title
          </BoardCardTitle>
          <span data-testid="sibling">s</span>
        </div>
      </MemoryRouter>,
    );
    const link = screen.getByTestId("title");
    expect(link).toHaveAttribute("draggable", "false");
    expect(link).toHaveAttribute("href", "/x");
    fireEvent.pointerDown(link);
    fireEvent.click(link);
    expect(onPointerDown).not.toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByTestId("sibling"));
    expect(onPointerDown).toHaveBeenCalledTimes(1);
  });
});

describe("BoardCardExpandButton", () => {
  it("is a Button that toggles without reaching the card", () => {
    const onToggle = vi.fn();
    const onClick = vi.fn();
    render(
      <div onClick={onClick}>
        <BoardCardExpandButton expanded={false} onToggle={onToggle} noun="stories" data-testid="expand" />
      </div>,
    );
    const btn = screen.getByRole("button", { name: "Expand stories" });
    expect(btn).toHaveAttribute("data-slot", "button");
    expect(btn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(btn);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
  });
});
