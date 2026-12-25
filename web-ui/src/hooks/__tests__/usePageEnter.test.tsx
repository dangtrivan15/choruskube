import { fireEvent, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

async function load() {
  vi.resetModules();
  const { usePageEnter } = await import("../usePageEnter");
  return usePageEnter;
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
});
