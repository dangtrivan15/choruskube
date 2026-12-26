import { describe, it, expect, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import { SidePanel, type SidePanelProps } from "../SidePanel";

function panel(props: Partial<SidePanelProps> = {}) {
  return (
    <SidePanel
      docked
      open
      onClose={vi.fn()}
      title="Node details"
      data-testid="panel"
      closeTestId="panel-close"
      closeLabel="Close node details"
      {...props}
    >
      <p>Body</p>
    </SidePanel>
  );
}

describe("SidePanel docked", () => {
  it("an aside named by its title, on the overlay tier with no border", () => {
    renderWithProviders(panel());
    const aside = screen.getByRole("complementary", { name: "Node details" });
    expect(aside).toHaveClass("bg-popover", "shadow-overlay", "rounded-xl", "motion-panel", "absolute");
    expect(aside.className).not.toMatch(/\bborder\b/);
  });

  it("open drops inert and marks data-open; closed is inert and unmarked", () => {
    const { rerender } = renderWithProviders(panel());
    const aside = screen.getByTestId("panel");
    expect(aside).toHaveAttribute("data-open");
    expect(aside).not.toHaveAttribute("inert");
    rerender(panel({ open: false }));
    expect(screen.getByTestId("panel")).not.toHaveAttribute("data-open");
    expect(screen.getByTestId("panel")).toHaveAttribute("inert");
  });

  it("instant passes through as data-instant", () => {
    const { rerender } = renderWithProviders(panel({ instant: true }));
    expect(screen.getByTestId("panel")).toHaveAttribute("data-instant");
    rerender(panel());
    expect(screen.getByTestId("panel")).not.toHaveAttribute("data-instant");
  });

  it("the close control is the shared Button with the close label and test id, and calls onClose", async () => {
    const onClose = vi.fn();
    renderWithProviders(panel({ onClose }));
    const close = screen.getByTestId("panel-close");
    expect(close).toHaveAttribute("data-slot", "button");
    expect(close).toHaveAccessibleName("Close node details");
    await userEvent.setup().click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("the close label defaults to Close", () => {
    renderWithProviders(panel({ closeLabel: undefined }));
    expect(screen.getByTestId("panel-close")).toHaveAccessibleName("Close");
  });

  it("the width is inline, and defaults to 330", () => {
    const { rerender } = renderWithProviders(panel());
    expect(screen.getByTestId("panel")).toHaveStyle({ width: "330px" });
    rerender(panel({ width: 420 }));
    expect(screen.getByTestId("panel")).toHaveStyle({ width: "420px" });
  });

  it("a resize prop renders the left-edge separator wired to its handler", () => {
    const onPointerDown = vi.fn();
    renderWithProviders(panel({ resize: { isDragging: false, onPointerDown } }));
    const separator = screen.getByRole("separator");
    expect(separator).toHaveAttribute("aria-label", "Resize left panel");
    expect(separator.parentElement).toHaveClass("flex");
    fireEvent.pointerDown(separator);
    expect(onPointerDown).toHaveBeenCalledTimes(1);
  });

  it("no resize prop renders no separator", () => {
    renderWithProviders(panel());
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
  });

  it("a keyboard open moves focus to the close control", () => {
    const { rerender } = renderWithProviders(panel({ open: false, instant: true }));
    expect(screen.getByTestId("panel-close")).not.toHaveFocus();
    rerender(panel({ open: true, instant: true }));
    expect(screen.getByTestId("panel-close")).toHaveFocus();
  });

  it("a pointer open leaves focus where it was", () => {
    const { rerender } = renderWithProviders(panel({ open: false }));
    rerender(panel({ open: true }));
    expect(screen.getByTestId("panel-close")).not.toHaveFocus();
  });

  it("the body is a container-query scroll area", () => {
    renderWithProviders(panel());
    const body = screen.getByText("Body").parentElement;
    expect(body).toHaveClass("@container", "min-h-0", "flex-1", "overflow-y-auto");
  });

  it("hands the close control to a closeRef", () => {
    const closeRef = { current: null as HTMLButtonElement | null };
    renderWithProviders(panel({ closeRef }));
    expect(closeRef.current).toBe(screen.getByTestId("panel-close"));
  });

  it("a hidden docked panel offers its reopen pill, which reopens it", async () => {
    const onClick = vi.fn();
    const reopen = { label: "Details", "data-testid": "p", onClick };
    const { rerender } = renderWithProviders(panel({ open: false, reopen }));
    const pill = screen.getByTestId("p");
    expect(pill).toHaveTextContent("Details");
    expect(pill).toHaveAttribute("data-slot", "button");
    await userEvent.setup().click(pill);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(panel({ open: true, reopen }));
    expect(screen.queryByTestId("p")).not.toBeInTheDocument();
  });

  it("hands the pill to the reopen ref", () => {
    const ref = { current: null as HTMLButtonElement | null };
    renderWithProviders(panel({ open: false, reopen: { label: "Details", "data-testid": "p", onClick: vi.fn(), ref } }));
    expect(ref.current).toBe(screen.getByTestId("p"));
  });

  it("(guard: a caller without reopen gains no second pill) a hidden panel renders only its aside", () => {
    const { container } = renderWithProviders(panel({ open: false }));
    expect(container.children).toHaveLength(1);
    expect(container.firstElementChild?.tagName).toBe("ASIDE");
  });
});

describe("SidePanel as a sheet", () => {
  function sheet(props: Partial<SidePanelProps> = {}) {
    return panel({ docked: false, sheetTestId: "sheet", ...props });
  }

  it("below the docked tier it is the bottom sheet", () => {
    const { rerender } = renderWithProviders(sheet({ open: false }));
    expect(screen.queryByTestId("sheet")).not.toBeInTheDocument();
    rerender(sheet());
    expect(screen.getByTestId("sheet")).toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.getByText("Body").parentElement).toHaveClass("px-4", "pb-4");
  });

  it("Escape dismisses it through onClose", async () => {
    const onClose = vi.fn();
    renderWithProviders(sheet({ onClose }));
    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("(guard: the sheet closes by its own control) the sheet never shows the reopen pill", () => {
    renderWithProviders(sheet({ open: false, reopen: { label: "Details", "data-testid": "p", onClick: vi.fn() } }));
    expect(screen.queryByTestId("p")).not.toBeInTheDocument();
  });

  it("hideTitle keeps the name but hides it", () => {
    renderWithProviders(sheet({ hideTitle: true }));
    expect(screen.getByTestId("sheet")).toHaveAccessibleName("Node details");
    expect(screen.getByText("Node details")).toHaveClass("sr-only");
  });
});
