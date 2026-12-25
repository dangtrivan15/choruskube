import { act, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

async function load() {
  vi.resetModules();
  const mod = await import("../usePageEnter");
  return mod.usePageEnter;
}

beforeEach(() => {
  vi.useRealTimers();
});

describe("usePageEnter", () => {
  it("a first visit rises", async () => {
    const usePageEnter = await load();
    const { result } = renderHook(() => usePageEnter());
    expect(result.current).toEqual({ "data-page-enter": "rise" });
  });

  it("a page mounted right after a key is instant", async () => {
    const usePageEnter = await load();
    fireEvent.keyDown(document, { key: "r" });
    const { result } = renderHook(() => usePageEnter());
    expect(result.current["data-page-enter"]).toBe("instant");
  });

  it("after a pointer input it rises", async () => {
    const usePageEnter = await load();
    fireEvent.keyDown(document, { key: "r" });
    fireEvent.pointerDown(document);
    const { result } = renderHook(() => usePageEnter());
    expect(result.current["data-page-enter"]).toBe("rise");
  });

  it("the value is fixed at mount", async () => {
    const usePageEnter = await load();
    fireEvent.pointerDown(document);
    const { result, rerender } = renderHook(() => usePageEnter());
    fireEvent.keyDown(document, { key: "r" });
    rerender();
    expect(result.current["data-page-enter"]).toBe("rise");
  });

  describe("settling", () => {
    afterEach(() => vi.useRealTimers());

    it("a settled page turns done once its enter has played", async () => {
      vi.useFakeTimers();
      vi.resetModules();
      const { usePageEnter, PAGE_ENTER_SETTLE_MS } = await import("../usePageEnter");
      fireEvent.pointerDown(document);
      const { result, rerender } = renderHook(({ s }) => usePageEnter(s), { initialProps: { s: false } });
      act(() => void vi.advanceTimersByTime(5000));
      expect(result.current["data-page-enter"]).toBe("rise");
      rerender({ s: true });
      act(() => void vi.advanceTimersByTime(PAGE_ENTER_SETTLE_MS - 1));
      expect(result.current["data-page-enter"]).toBe("rise");
      act(() => void vi.advanceTimersByTime(1));
      expect(result.current["data-page-enter"]).toBe("done");
    });

    it("an instant page stays instant once settled", async () => {
      vi.useFakeTimers();
      const usePageEnter = await load();
      fireEvent.keyDown(document, { key: "r" });
      const { result } = renderHook(() => usePageEnter(true));
      act(() => void vi.advanceTimersByTime(1000));
      expect(result.current["data-page-enter"]).toBe("instant");
    });

    it("without the settled flag a page never turns done", async () => {
      vi.useFakeTimers();
      const usePageEnter = await load();
      fireEvent.pointerDown(document);
      const { result } = renderHook(() => usePageEnter());
      act(() => void vi.advanceTimersByTime(5000));
      expect(result.current["data-page-enter"]).toBe("rise");
    });
  });
});
