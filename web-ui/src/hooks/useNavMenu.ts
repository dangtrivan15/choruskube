import { useCallback, useEffect, useRef, useState } from "react";
import type { DOMAttributes, RefObject } from "react";
import { useLocation } from "react-router";
import { NO_HOVER_QUERY, useMediaQuery } from "@/hooks/useMediaQuery";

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
  /** The overlay's last open was a tap or a no-hover activation, so it offers a pin button, through a tap-away exit too. A hover-open, a pin, and a close that is instant (Escape, navigation, a link click) clear it. */
  openedByTap: boolean;
  /** Unpinned on a device that cannot hover: every activation of the trigger opens the menu, so the trigger is a menu button, not a pin toggle. */
  triggerOpensMenu: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  togglePin(): void;
  /** The overlay's pin button: pins, then returns focus to the trigger, as the overlay holding it unmounts. */
  pinFromMenu(): void;
  /** Close at once, as a click on a link inside the overlay does. */
  close(): void;
  /** The click opens the menu for a touch or pen tap, or on a device that cannot hover; otherwise a mouse or the keyboard pins. */
  triggerHandlers: Pick<
    DOMAttributes<HTMLElement>,
    "onPointerEnter" | "onPointerLeave" | "onPointerDown" | "onPointerCancel" | "onClick"
  >;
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
  const noHover = useMediaQuery(NO_HOVER_QUERY);
  const [hovering, setHovering] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const [tapOpen, setTapOpen] = useState(false);
  const [tapped, setTapped] = useState(false);
  const [instant, setInstant] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Handlers read these between renders, so they mirror the state they sit beside.
  const hoveringRef = useRef(false);
  const focusWithinRef = useRef(false);
  // React's synthetic click does not expose pointerType, so the trigger's pointerdown leaves it here.
  const lastPointerTypeRef = useRef<string | null>(null);

  const open = !pinned && (hovering || focusWithin || tapOpen);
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
    setTapOpen(false);
    // An instant close has no exit for the pin button to stay through.
    setTapped(false);
    setInstant(true);
  }, [cancelTimer, setHover, setFocus]);

  useEffect(() => cancelTimer, [cancelTimer]);

  const onPointerEnter = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType !== "mouse") return;
      cancelTimer();
      setHover(true);
      // A mouse over an already tap-open menu is not a new open, and must not pull its Pin button away.
      if (!openRef.current) setTapped(false);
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
      // Only a blur that ends a focus hold closes at once; an outside tap already released it.
      const held = focusWithinRef.current;
      setFocus(false);
      if (held && !hoveringRef.current) setInstant(true);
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

  const pinFromMenu = useCallback(() => {
    togglePin();
    triggerRef.current?.focus();
  }, [togglePin]);

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    lastPointerTypeRef.current = e.pointerType;
  }, []);

  const onPointerCancel = useCallback(() => {
    lastPointerTypeRef.current = null;
  }, []);

  const onTriggerClick = useCallback((e: React.MouseEvent<HTMLElement>) => {
    const type = lastPointerTypeRef.current;
    lastPointerTypeRef.current = null;
    // A keyboard click has detail 0, whatever pointer last went down on the trigger.
    const tapped = e.detail !== 0 && (type === "touch" || type === "pen");
    if (!(tapped || noHover) || pinned) {
      togglePin();
      return;
    }
    if (tapOpen) {
      // A resting mouse still holds hover on a device that reports no hover; release it or the menu stays open.
      cancelTimer();
      setHover(false);
      setTapOpen(false);
      setFocus(false);
    } else {
      setTapOpen(true);
      setTapped(true);
    }
    setInstant(false);
  }, [pinned, noHover, tapOpen, togglePin, setFocus, setHover, cancelTimer]);

  // Capture phase, so a handler that stops a pointerdown's propagation cannot keep the menu open.
  useEffect(() => {
    if (!tapOpen) return;
    const onPointerDownAnywhere = (e: PointerEvent) => {
      const target = e.target instanceof Node ? e.target : null;
      if (target && (document.getElementById(NAV_MENU_ID)?.contains(target) || triggerRef.current?.contains(target))) return;
      setTapOpen(false);
      setFocus(false);
      setInstant(false);
    };
    document.addEventListener("pointerdown", onPointerDownAnywhere, true);
    return () => document.removeEventListener("pointerdown", onPointerDownAnywhere, true);
  }, [tapOpen, setFocus]);

  return {
    pinned,
    open,
    instant,
    openedByTap: !pinned && tapped,
    triggerOpensMenu: !pinned && noHover,
    triggerRef,
    togglePin,
    pinFromMenu,
    close,
    triggerHandlers: { onPointerEnter, onPointerLeave, onPointerDown, onPointerCancel, onClick: onTriggerClick },
    menuHandlers: { onPointerEnter, onPointerLeave, onFocus, onBlur },
  };
}
