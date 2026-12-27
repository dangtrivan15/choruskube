import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { NavLink } from "react-router";
import { renderWithProviders } from "@/__tests__/test-utils";
import {
  useNavMenu,
  NAV_PIN_STORAGE_KEY,
  NAV_PINNED_DEFAULT,
  NAV_CLOSE_DELAY_MS,
  NAV_MENU_ID,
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
      >
        menu
      </button>
      <nav
        id={NAV_MENU_ID}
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

const touch = { pointerType: "touch" };
const tap = (el: HTMLElement, pointer: { pointerType: string } = touch) => {
  fireEvent.pointerDown(el, pointer);
  fireEvent.click(el, { detail: 1 });
};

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

  it("a touch or pen pointer entering never opens it; only a tap does", () => {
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

  it("a touch tap opens the menu with its transition and does not pin", () => {
    renderWithProviders(<Harness />);
    tap(screen.getByTestId("trigger"));
    expect(isOpen()).toBe(true);
    expect(isInstant()).toBe(false);
    expect(latest.openedByTap).toBe(true);
    expect(latest.pinned).toBe(false);
    expect(localStorage.getItem(NAV_PIN_STORAGE_KEY)).toBe("false");
  });

  it("a pen tap opens it too", () => {
    renderWithProviders(<Harness />);
    tap(screen.getByTestId("trigger"), { pointerType: "pen" });
    expect(isOpen()).toBe(true);
    expect(latest.pinned).toBe(false);
  });

  it("a second tap on the trigger closes it with the exit transition", () => {
    renderWithProviders(<Harness />);
    tap(screen.getByTestId("trigger"));
    tap(screen.getByTestId("trigger"));
    expect(isOpen()).toBe(false);
    expect(isInstant()).toBe(false);
  });

  it("the pin button's flag outlasts the close, so it stays through the exit, until a hover-open or a pin", () => {
    renderWithProviders(<Harness />);
    tap(screen.getByTestId("trigger"));
    fireEvent.pointerDown(document.body, touch);
    expect(isOpen()).toBe(false);
    expect(latest.openedByTap).toBe(true);
    fireEvent.pointerEnter(screen.getByTestId("trigger"), mouse);
    expect(latest.openedByTap).toBe(false);
  });

  it("pinFromMenu pins and returns focus to the trigger", () => {
    renderWithProviders(<Harness />);
    tap(screen.getByTestId("trigger"));
    act(() => screen.getByTestId("link-a").focus());
    act(() => latest.pinFromMenu());
    expect(latest.pinned).toBe(true);
    expect(screen.getByTestId("trigger")).toHaveFocus();
  });

  it("a pointerdown outside closes a tap-opened menu without instant", () => {
    renderWithProviders(<Harness />);
    tap(screen.getByTestId("trigger"));
    fireEvent.pointerDown(document.body, touch);
    expect(isOpen()).toBe(false);
    expect(isInstant()).toBe(false);
  });

  it("an outside tap closes it with the exit transition even when focus was inside and then blurs", () => {
    renderWithProviders(<Harness />);
    tap(screen.getByTestId("trigger"));
    act(() => screen.getByTestId("link-a").focus());
    fireEvent.pointerDown(document.body, touch);
    act(() => screen.getByTestId("link-a").blur());
    expect(isOpen()).toBe(false);
    expect(isInstant()).toBe(false);
  });

  it("an outside element that stops pointerdown propagation still closes a tap-opened menu", () => {
    renderWithProviders(
      <>
        <Harness />
        <button data-testid="stopper" onPointerDown={(e) => e.stopPropagation()}>
          stop
        </button>
      </>,
    );
    tap(screen.getByTestId("trigger"));
    fireEvent.pointerDown(screen.getByTestId("stopper"), touch);
    expect(isOpen()).toBe(false);
    expect(isInstant()).toBe(false);
  });

  it("a touch pointerdown that is cancelled leaves the next keyboard click to pin", () => {
    renderWithProviders(<Harness />);
    fireEvent.pointerDown(screen.getByTestId("trigger"), touch);
    fireEvent.pointerCancel(screen.getByTestId("trigger"), touch);
    fireEvent.click(screen.getByTestId("trigger"), { detail: 0 });
    expect(latest.pinned).toBe(true);
    expect(isOpen()).toBe(false);
  });

  it("a keyboard click pins even when a touch pointerdown was never followed by its click", () => {
    renderWithProviders(<Harness />);
    fireEvent.pointerDown(screen.getByTestId("trigger"), touch);
    fireEvent.click(screen.getByTestId("trigger"), { detail: 0 });
    expect(latest.pinned).toBe(true);
  });

  it("a pointerdown inside the menu keeps a tap-opened menu open", () => {
    renderWithProviders(<Harness />);
    tap(screen.getByTestId("trigger"));
    fireEvent.pointerDown(screen.getByTestId("link-a"), touch);
    expect(isOpen()).toBe(true);
  });

  it("Escape and a route change close a tap-opened menu at once", () => {
    renderWithProviders(<Harness />);
    tap(screen.getByTestId("trigger"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(isOpen()).toBe(false);
    expect(isInstant()).toBe(true);
    tap(screen.getByTestId("trigger"));
    expect(isOpen()).toBe(true);
    expect(isInstant()).toBe(false);
    fireEvent.click(screen.getByTestId("elsewhere"));
    expect(isOpen()).toBe(false);
    expect(isInstant()).toBe(true);
  });

  it("an Escape-closed tap-open menu does not offer Pin menu on its next open", () => {
    renderWithProviders(<Harness />);
    tap(screen.getByTestId("trigger"));
    expect(latest.openedByTap).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(latest.openedByTap).toBe(false);
    fireEvent.pointerEnter(screen.getByTestId("trigger"), mouse);
    expect(isOpen()).toBe(true);
    expect(latest.openedByTap).toBe(false);
  });

  it("pinning from a tap-opened menu pins and closes the overlay", () => {
    renderWithProviders(<Harness />);
    tap(screen.getByTestId("trigger"));
    act(() => latest.togglePin());
    expect(latest.pinned).toBe(true);
    expect(latest.openedByTap).toBe(false);
    expect(isOpen()).toBe(false);
  });

  it("a mouse click still pins", () => {
    renderWithProviders(<Harness />);
    tap(screen.getByTestId("trigger"), mouse);
    expect(latest.pinned).toBe(true);
    expect(latest.openedByTap).toBe(false);
  });

  it("a keyboard click still pins, even after an earlier tap", () => {
    renderWithProviders(<Harness />);
    tap(screen.getByTestId("trigger"));
    tap(screen.getByTestId("trigger"));
    fireEvent.click(screen.getByTestId("trigger"));
    expect(latest.pinned).toBe(true);
    expect(isOpen()).toBe(false);
  });

  it("a tap while pinned unpins", () => {
    localStorage.setItem(NAV_PIN_STORAGE_KEY, "true");
    renderWithProviders(<Harness />);
    tap(screen.getByTestId("trigger"));
    expect(latest.pinned).toBe(false);
    expect(isOpen()).toBe(false);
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
