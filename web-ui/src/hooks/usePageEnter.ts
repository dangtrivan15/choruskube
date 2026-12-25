import { useState } from "react";
import { installInputModality, lastInputWasKeyboard } from "@/lib/inputModality";

export const PAGE_ENTER_KEYBOARD_WINDOW_MS = 1000;

// Installed here, not in main.tsx: the first page mounts after the first input anyway.
if (typeof document !== "undefined") installInputModality();

/** Read once per mount, so a later key never cancels an enter already running. */
export function usePageEnter(): { "data-page-enter": "rise" | "instant" } {
  const [mode] = useState<"rise" | "instant">(() =>
    lastInputWasKeyboard(PAGE_ENTER_KEYBOARD_WINDOW_MS) ? "instant" : "rise",
  );
  return { "data-page-enter": mode };
}
