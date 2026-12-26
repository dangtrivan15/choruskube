import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

async function fresh() {
  vi.resetModules();
  const mod = await import("../inputModality");
  mod.installInputModality();
  return mod;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("inputModality", () => {
  it("a keydown makes the latest input keyboard, and a pointerdown makes it pointer", async () => {
    const { lastInputWasKeyboard } = await fresh();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "r" }));
    expect(lastInputWasKeyboard()).toBe(true);
    document.dispatchEvent(new Event("pointerdown"));
    expect(lastInputWasKeyboard()).toBe(false);
  });

  it("nothing before the first input is keyboard", async () => {
    const { lastInputWasKeyboard } = await fresh();
    expect(lastInputWasKeyboard()).toBe(false);
    expect(lastInputWasKeyboard(1000)).toBe(false);
  });

  it("an input older than the window is not keyboard", async () => {
    const { lastInputWasKeyboard } = await fresh();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "r" }));
    vi.advanceTimersByTime(1001);
    expect(lastInputWasKeyboard(1000)).toBe(false);
    expect(lastInputWasKeyboard()).toBe(true);
  });

  it("a pointerdown within the window is a pointer input; a key, none at all, or an older press is not", async () => {
    const { lastInputWasPointer } = await fresh();
    expect(lastInputWasPointer(1000)).toBe(false);
    document.dispatchEvent(new Event("pointerdown"));
    expect(lastInputWasPointer(1000)).toBe(true);
    vi.advanceTimersByTime(1001);
    expect(lastInputWasPointer(1000)).toBe(false);
    document.dispatchEvent(new Event("pointerdown"));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    expect(lastInputWasPointer(1000)).toBe(false);
  });

  it.each(["Shift", "Control", "Alt", "Meta"])("a modifier-only %s key does not count", async (key) => {
    const { lastInputWasKeyboard } = await fresh();
    document.dispatchEvent(new KeyboardEvent("keydown", { key }));
    expect(lastInputWasKeyboard()).toBe(false);
  });

  it("a listener that stops propagation cannot hide the key", async () => {
    const { lastInputWasKeyboard } = await fresh();
    const el = document.createElement("button");
    document.body.appendChild(el);
    el.addEventListener("keydown", (e) => e.stopPropagation());
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true }));
    expect(lastInputWasKeyboard()).toBe(true);
    el.remove();
  });

  it("installing twice adds one listener pair", async () => {
    vi.resetModules();
    const { installInputModality } = await import("../inputModality");
    const spy = vi.spyOn(document, "addEventListener");
    installInputModality();
    installInputModality();
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });
});
