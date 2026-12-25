import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { useDndMonitor } from "@dnd-kit/core";
import { Layers } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui/button";
import { Board, BoardCard, BoardCardExpandButton, BoardCardTitle, BoardColumn } from "../Board";

// No dnd-kit mock: these tests drive the real keyboard sensor through a real DndContext.

function ExpandableCard() {
  const [expanded, setExpanded] = useState(false);
  return (
    <BoardCard dragId="c1" dragData={{ stage: "backlog" }} data-testid="card">
      <BoardCardTitle to="/x" icon={Layers} data-testid="title">
        Title
      </BoardCardTitle>
      <BoardCardExpandButton
        expanded={expanded}
        onToggle={() => setExpanded((v) => !v)}
        noun="stories"
        data-testid="expand"
      />
      <Button size="sm">Retry</Button>
    </BoardCard>
  );
}

function PickUpSpy({ onPickUp }: { onPickUp: () => void }) {
  useDndMonitor({ onDragStart: onPickUp });
  return null;
}

function renderBoard(onPickUp: () => void = () => {}) {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route
          path="/"
          element={
            <Board data-testid="board" onDragEnd={vi.fn()}>
              <PickUpSpy onPickUp={onPickUp} />
              <BoardColumn id="backlog" title="Backlog" count={1} emptyTitle="x">
                <ExpandableCard />
              </BoardColumn>
              <BoardColumn id="in_progress" title="In Progress" count={0} emptyTitle="x" />
            </Board>
          }
        />
        <Route path="/x" element={<p data-testid="x-page">x</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

// The keyboard sensor adds its document keydown listener in a `setTimeout`, so a timer queued after it
// runs after it. `await act(async () => {})` settles on setImmediate, which beats a 1ms timer.
const sensorListening = () => act(() => new Promise<void>((resolve) => setTimeout(resolve)));

// An active keyboard sensor outlives its DndContext and would take the next test's Enter as a drop.
afterEach(async () => {
  if (document.querySelector('[aria-pressed="true"]')) {
    await sensorListening();
    fireEvent.keyDown(document, { code: "Escape", key: "Escape" });
  }
});

describe("Board keyboard", () => {
  it("Space on the card picks it up", async () => {
    const onPickUp = vi.fn();
    renderBoard(onPickUp);
    const card = screen.getByTestId("card");

    fireEvent.keyDown(card, { code: "Space", key: " " });
    expect(card).toHaveAttribute("aria-pressed", "true");
    expect(onPickUp).toHaveBeenCalledTimes(1);

    await sensorListening();
    fireEvent.keyDown(document, { code: "Escape", key: "Escape" });
    expect(card).not.toHaveAttribute("aria-pressed");
  });

  it("Enter on a button inside a card leaves the card in place", () => {
    const onPickUp = vi.fn();
    renderBoard(onPickUp);

    fireEvent.keyDown(screen.getByRole("button", { name: "Retry" }), { code: "Enter", key: "Enter" });

    expect(screen.getByTestId("card")).not.toHaveAttribute("aria-pressed");
    expect(onPickUp).not.toHaveBeenCalled();
  });

  it("Enter on the title opens its page without picking the card up", async () => {
    const user = userEvent.setup();
    const onPickUp = vi.fn();
    renderBoard(onPickUp);

    act(() => screen.getByTestId("title").focus());
    await user.keyboard("{Enter}");

    expect(await screen.findByTestId("x-page")).toBeInTheDocument();
    expect(onPickUp).not.toHaveBeenCalled();
  });

  it("Enter on the expand button toggles it, not the card", async () => {
    const user = userEvent.setup();
    const onPickUp = vi.fn();
    renderBoard(onPickUp);

    act(() => screen.getByTestId("expand").focus());
    await user.keyboard("{Enter}");

    expect(screen.getByTestId("expand")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("card")).not.toHaveAttribute("aria-pressed");
    expect(onPickUp).not.toHaveBeenCalled();
  });
});
