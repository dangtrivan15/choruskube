import { useEffect, useState } from "react";
import { installInputModality, KEYBOARD_ACTION_WINDOW_MS, lastInputWasKeyboard } from "@/lib/inputModality";

export type PageEnterMode = "rise" | "instant" | "done";

export const PAGE_ENTER_KEYBOARD_WINDOW_MS = KEYBOARD_ACTION_WINDOW_MS;
// Longer than --dur-enter plus six --stagger-enter steps (590ms), with a frame to spare.
export const PAGE_ENTER_SETTLE_MS = 700;

// Installed at module load, not in main.tsx, which a downstream build replaces. Loading with the
// bundle, it still sees a key pressed before the first page mounts.
if (typeof document !== "undefined") installInputModality();

/** Read once per mount so a later key never cancels a running enter; once settled it turns done, so an item mounted later appears in place. */
export function usePageEnter(settled?: boolean): { "data-page-enter": PageEnterMode } {
  const [mode, setMode] = useState<PageEnterMode>(() =>
    lastInputWasKeyboard(PAGE_ENTER_KEYBOARD_WINDOW_MS) ? "instant" : "rise",
  );
  useEffect(() => {
    if (mode !== "rise" || !settled) return;
    const id = setTimeout(() => setMode("done"), PAGE_ENTER_SETTLE_MS);
    return () => clearTimeout(id);
  }, [mode, settled]);
  return { "data-page-enter": mode };
}
