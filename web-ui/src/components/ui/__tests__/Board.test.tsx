import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Layers } from "lucide-react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BoardCard, BoardCardExpandButton, BoardCardTitle, BoardColumn } from "../Board";

const dnd = vi.hoisted(() => ({
  isOver: false,
  isDragging: false,
  transform: null as { x: number; y: number; scaleX: number; scaleY: number } | null,
  setDroppableRef: vi.fn(),
  setDraggableRef: vi.fn(),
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
  useDraggable.mockImplementation(() => ({
    setNodeRef: dnd.setDraggableRef,
    isDragging: dnd.isDragging,
    transform: dnd.transform,
    listeners: {},
    attributes: { "aria-pressed": dnd.isDragging },
  }));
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

  it("keeps keydown off the card so Enter follows the link", () => {
    const onKeyDown = vi.fn();
    render(
      <MemoryRouter>
        <div onKeyDown={onKeyDown}>
          <BoardCardTitle to="/x" icon={Layers} data-testid="title">
            Title
          </BoardCardTitle>
        </div>
      </MemoryRouter>,
    );
    fireEvent.keyDown(screen.getByTestId("title"), { key: "Enter" });
    expect(onKeyDown).not.toHaveBeenCalled();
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

  it("keeps keydown off the card so Enter expands instead of picking it up", () => {
    const onKeyDown = vi.fn();
    render(
      <div onKeyDown={onKeyDown}>
        <BoardCardExpandButton expanded={false} onToggle={vi.fn()} noun="stories" data-testid="expand" />
      </div>,
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "Expand stories" }), { key: "Enter" });
    expect(onKeyDown).not.toHaveBeenCalled();
  });
});
