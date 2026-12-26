const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);
const installed = new WeakSet<Document>();

/** How long after a key a navigation, enter or scroll counts as that key's action. */
export const KEYBOARD_ACTION_WINDOW_MS = 1000;

let lastKind: "keyboard" | "pointer" | null = null;
let lastAt = 0;

function record(kind: "keyboard" | "pointer") {
  lastKind = kind;
  lastAt = Date.now();
}

/** Capture phase, so a handler that stops propagation cannot hide an input. */
export function installInputModality(doc: Document = document): void {
  if (installed.has(doc)) return;
  installed.add(doc);
  doc.addEventListener(
    "keydown",
    (e) => {
      // A bare modifier is no action: Cmd-clicking a link stays a pointer input.
      if (!MODIFIER_KEYS.has(e.key)) record("keyboard");
    },
    true,
  );
  doc.addEventListener("pointerdown", () => record("pointer"), true);
}

/** Was the latest input a key, and no longer ago than `withinMs`? */
export function lastInputWasKeyboard(withinMs: number = Infinity): boolean {
  return lastKind === "keyboard" && Date.now() - lastAt <= withinMs;
}

/** Was the latest input a pointer press, and no longer ago than `withinMs`? */
export function lastInputWasPointer(withinMs: number = Infinity): boolean {
  return lastKind === "pointer" && Date.now() - lastAt <= withinMs;
}
