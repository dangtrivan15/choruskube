import { useState } from "react";
import { installInputModality, lastInputWasKeyboard } from "@/lib/inputModality";

export const PAGE_ENTER_KEYBOARD_WINDOW_MS = 1000;

// Installed at module load, not in main.tsx, which a downstream build replaces. Loading with the
// bundle, it still sees a key pressed before the first page mounts.
if (typeof document !== "undefined") installInputModality();

/** Read once per mount, so a later key never cancels an enter already running. */
export function usePageEnter(): { "data-page-enter": "rise" | "instant" } {
  const [mode] = useState<"rise" | "instant">(() =>
    lastInputWasKeyboard(PAGE_ENTER_KEYBOARD_WINDOW_MS) ? "instant" : "rise",
  );
  return { "data-page-enter": mode };
}
