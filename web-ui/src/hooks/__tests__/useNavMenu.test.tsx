import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { NavLink } from "react-router";
import { renderWithProviders } from "@/__tests__/test-utils";
import {
  useNavMenu,
  NAV_PIN_STORAGE_KEY,
  NAV_PINNED_DEFAULT,
  NAV_CLOSE_DELAY_MS,
} from "@/hooks/useNavMenu";

let latest: ReturnType<typeof useNavMenu>;

function Harness() {
  const nav = useNavMenu();
  latest = nav;
  return (
    <div>
      <button
        type="button"
        data-testid="trigger"
        ref={nav.triggerRef}
        {...nav.triggerHandlers}
        onClick={nav.togglePin}
      >
        menu
      </button>
      <nav
        data-testid="menu"
        {...nav.menuHandlers}
        data-open={nav.open ? "" : undefined}
        data-instant={nav.instant ? "" : undefined}
      >
        <a href="#a" data-testid="link-a">
          a
        </a>
        <a href="#b" data-testid="link-b">
          b
        </a>
      </nav>
      <NavLink to="/elsewhere" data-testid="elsewhere">
        elsewhere
      </NavLink>
    </div>
  );
}

const isOpen = () => screen.getByTestId("menu").hasAttribute("data-open");
const isInstant = () => screen.getByTestId("menu").hasAttribute("data-instant");
const mouse = { pointerType: "mouse" };

describe("useNavMenu", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    // The tests that open the menu assume unpinned; the default's own test clears it.
    localStorage.setItem(NAV_PIN_STORAGE_KEY, "false");
  });
  afterEach(() => {
    localStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("a mouse on the trigger opens the menu at once, and leaving closes it after 150ms", () => {
    renderWithProviders(<Harness />);
    const trigger = screen.getByTestId("trigger");
    fireEvent.pointerEnter(trigger, mouse);
    expect(isOpen()).toBe(true);
    fireEvent.pointerLeave(trigger, mouse);
    act(() => void vi.advanceTimersByTime(NAV_CLOSE_DELAY_MS - 1));
    expect(isOpen()).toBe(true);
    act(() => void vi.advanceTimersByTime(1));
    expect(isOpen()).toBe(false);
  });

  it("pointer travel from the trigger into the menu keeps it open", () => {
    renderWithProviders(<Harness />);
    fireEvent.pointerEnter(screen.getByTestId("trigger"), mouse);
    fireEvent.pointerLeave(screen.getByTestId("trigger"), mouse);
    act(() => void vi.advanceTimersByTime(100));
    fireEvent.pointerEnter(screen.getByTestId("menu"), mouse);
    act(() => void vi.advanceTimersByTime(300));
    expect(isOpen()).toBe(true);
  });

  it("a touch or pen pointer never opens it", () => {
    renderWithProviders(<Harness />);
    fireEvent.pointerEnter(screen.getByTestId("trigger"), { pointerType: "touch" });
    expect(isOpen()).toBe(false);
    fireEvent.pointerEnter(screen.getByTestId("trigger"), { pointerType: "pen" });
    expect(isOpen()).toBe(false);
  });

  it("focus inside keeps it open after the pointer leaves", () => {
    renderWithProviders(<Harness />);
    fireEvent.pointerEnter(screen.getByTestId("trigger"), mouse);
    act(() => screen.getByTestId("link-a").focus());
    fireEvent.pointerLeave(screen.getByTestId("trigger"), mouse);
    act(() => void vi.advanceTimersByTime(500));
    expect(isOpen()).toBe(true);
    act(() => screen.getByTestId("link-a").blur());
    expect(isOpen()).toBe(false);
    expect(isInstant()).toBe(true);
  });

  it("focus alone never opens it", () => {
    renderWithProviders(<Harness />);
    act(() => screen.getByTestId("link-a").focus());
    expect(isOpen()).toBe(false);
  });

  it("Escape closes it at once and returns focus to the trigger when focus was inside", () => {
    renderWithProviders(<Harness />);
    fireEvent.pointerEnter(screen.getByTestId("trigger"), mouse);
    act(() => screen.getByTestId("link-a").focus());
    fireEvent.keyDown(document, { key: "Escape" });
    expect(isOpen()).toBe(false);
    expect(isInstant()).toBe(true);
    expect(screen.getByTestId("trigger")).toHaveFocus();
  });

  it("Escape with focus outside closes it and leaves focus alone", () => {
    renderWithProviders(<Harness />);
    fireEvent.pointerEnter(screen.getByTestId("trigger"), mouse);
    act(() => screen.getByTestId("elsewhere").focus());
    fireEvent.keyDown(document, { key: "Escape" });
    expect(isOpen()).toBe(false);
    expect(screen.getByTestId("elsewhere")).toHaveFocus();
  });

  it("togglePin pins, persists, and stops the hover menu", () => {
    renderWithProviders(<Harness />);
    act(() => latest.togglePin());
    expect(latest.pinned).toBe(true);
    expect(localStorage.getItem(NAV_PIN_STORAGE_KEY)).toBe("true");
    fireEvent.pointerEnter(screen.getByTestId("trigger"), mouse);
    expect(isOpen()).toBe(false);
    act(() => latest.togglePin());
    expect(latest.pinned).toBe(false);
    expect(localStorage.getItem(NAV_PIN_STORAGE_KEY)).toBe("false");
    // The pointer still rests on the trigger, but unpinning must not pop the menu open.
    expect(isOpen()).toBe(false);
    // Only a fresh pointer entry opens it again.
    fireEvent.pointerLeave(screen.getByTestId("trigger"), mouse);
    fireEvent.pointerEnter(screen.getByTestId("trigger"), mouse);
    expect(isOpen()).toBe(true);
  });

  it("a throwing setItem does not stop the pin flipping", () => {
    renderWithProviders(<Harness />);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    act(() => latest.togglePin());
    expect(latest.pinned).toBe(true);
    act(() => latest.togglePin());
    expect(latest.pinned).toBe(false);
  });

  it("unmounting with the close timer pending sets no state afterwards", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { unmount } = renderWithProviders(<Harness />);
    fireEvent.pointerEnter(screen.getByTestId("trigger"), mouse);
    fireEvent.pointerLeave(screen.getByTestId("trigger"), mouse);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    act(() => void vi.advanceTimersByTime(NAV_CLOSE_DELAY_MS * 2));
    expect(errors).not.toHaveBeenCalled();
  });

  it("reads a stored pin", () => {
    localStorage.setItem(NAV_PIN_STORAGE_KEY, "true");
    renderWithProviders(<Harness />);
    expect(latest.pinned).toBe(true);
  });

  it("a throwing storage falls back to the default without writing on mount", () => {
    localStorage.clear();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    renderWithProviders(<Harness />);
    expect(latest.pinned).toBe(NAV_PINNED_DEFAULT);
    expect(setItem).not.toHaveBeenCalled();
  });

  it("close() shuts it at once even with the pointer resting and focus inside", () => {
    renderWithProviders(<Harness />);
    fireEvent.pointerEnter(screen.getByTestId("trigger"), mouse);
    act(() => screen.getByTestId("link-a").focus());
    act(() => latest.close());
    expect(isOpen()).toBe(false);
    expect(isInstant()).toBe(true);
  });

  it("a route change closes the menu instantly", () => {
    renderWithProviders(<Harness />);
    fireEvent.pointerEnter(screen.getByTestId("trigger"), mouse);
    expect(isOpen()).toBe(true);
    fireEvent.click(screen.getByTestId("elsewhere"));
    expect(isOpen()).toBe(false);
    expect(isInstant()).toBe(true);
  });
});
