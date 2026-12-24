import { useCallback, useEffect, useRef, useState } from "react";
import type { DOMAttributes, RefObject } from "react";
import { useLocation } from "react-router";

export const NAV_MENU_ID = "app-nav";
export const NAV_PIN_STORAGE_KEY = "nav-pinned";
export const NAV_PINNED_DEFAULT = false;
export const NAV_CLOSE_DELAY_MS = 150;

export interface NavMenuController {
  pinned: boolean;
  /** The overlay shows; always false while pinned. */
  open: boolean;
  /** The last close was keyboard- or route-driven: no transition. */
  instant: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  togglePin(): void;
  /** Close at once, as a click on a link inside the overlay does. */
  close(): void;
  triggerHandlers: Pick<DOMAttributes<HTMLElement>, "onPointerEnter" | "onPointerLeave">;
  menuHandlers: Pick<
    DOMAttributes<HTMLElement>,
    "onPointerEnter" | "onPointerLeave" | "onFocus" | "onBlur"
  >;
}

function readPinned(): boolean {
  try {
    const stored = localStorage.getItem(NAV_PIN_STORAGE_KEY);
    if (stored === "true") return true;
    if (stored === "false") return false;
  } catch {
    // Blocked storage: fall through to the default.
  }
  return NAV_PINNED_DEFAULT;
}

export function useNavMenu(): NavMenuController {
  const [pinned, setPinned] = useState(readPinned);
  const [hovering, setHovering] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const [instant, setInstant] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Handlers read these between renders, so they mirror the state they sit beside.
  const hoveringRef = useRef(false);
  const focusWithinRef = useRef(false);

  const open = !pinned && (hovering || focusWithin);
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  const cancelTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const setHover = useCallback((value: boolean) => {
    hoveringRef.current = value;
    setHovering(value);
  }, []);

  const setFocus = useCallback((value: boolean) => {
    focusWithinRef.current = value;
    setFocusWithin(value);
  }, []);

  const close = useCallback(() => {
    cancelTimer();
    setHover(false);
    setFocus(false);
    setInstant(true);
  }, [cancelTimer, setHover, setFocus]);

  useEffect(() => cancelTimer, [cancelTimer]);

  const onPointerEnter = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType !== "mouse") return;
      cancelTimer();
      setHover(true);
      setInstant(false);
    },
    [cancelTimer, setHover],
  );

  const onPointerLeave = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType !== "mouse") return;
      cancelTimer();
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setHover(false);
      }, NAV_CLOSE_DELAY_MS);
    },
    [cancelTimer, setHover],
  );

  // A closed overlay is inert, so focus reaches it only while it is open; focus never opens it.
  const onFocus = useCallback(() => {
    if (openRef.current) setFocus(true);
  }, [setFocus]);

  const onBlur = useCallback(
    (e: React.FocusEvent<HTMLElement>) => {
      if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
      setFocus(false);
      if (!hoveringRef.current) setInstant(true);
    },
    [setFocus],
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const hadFocus = focusWithinRef.current;
      close();
      if (hadFocus) triggerRef.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, close]);

  const { pathname } = useLocation();
  const lastPathRef = useRef(pathname);
  useEffect(() => {
    if (lastPathRef.current === pathname) return;
    lastPathRef.current = pathname;
    close();
  }, [pathname, close]);

  const togglePin = useCallback(() => {
    const next = !pinned;
    setPinned(next);
    try {
      localStorage.setItem(NAV_PIN_STORAGE_KEY, String(next));
    } catch {
      // The pin still holds for this session.
    }
    close();
  }, [pinned, close]);

  return {
    pinned,
    open,
    instant,
    triggerRef,
    togglePin,
    close,
    triggerHandlers: { onPointerEnter, onPointerLeave },
    menuHandlers: { onPointerEnter, onPointerLeave, onFocus, onBlur },
  };
}
