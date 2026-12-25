import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOW_TICK_MS, useNow } from "../useNow";

const T0 = new Date("2026-12-25T12:00:00Z").getTime();

describe("useNow", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("returns the time at mount, then the time of each tick", () => {
    const { result } = renderHook(() => useNow());
    expect(result.current).toBe(T0);
    act(() => {
      vi.advanceTimersByTime(NOW_TICK_MS);
    });
    expect(result.current).toBe(T0 + NOW_TICK_MS);
  });

  it("every caller shares one interval: the first starts it and the last clears it", () => {
    const setSpy = vi.spyOn(globalThis, "setInterval");
    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    const a = renderHook(() => useNow());
    const b = renderHook(() => useNow());
    const c = renderHook(() => useNow());
    const ticks = setSpy.mock.calls.filter(([, ms]) => ms === NOW_TICK_MS);
    expect(ticks).toHaveLength(1);
    a.unmount();
    b.unmount();
    expect(clearSpy).not.toHaveBeenCalled();
    c.unmount();
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  it("a caller mounted between ticks reads its own mount time", () => {
    const first = renderHook(() => useNow());
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    const second = renderHook(() => useNow());
    expect(first.result.current).toBe(T0);
    expect(second.result.current).toBe(T0 + 20_000);
    first.unmount();
    second.unmount();
  });
});
