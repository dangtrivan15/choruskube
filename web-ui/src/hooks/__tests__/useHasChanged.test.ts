import { describe, it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import { useHasChanged } from "../useHasChanged";

describe("useHasChanged", () => {
  it("is false on mount and after a rerender with the same value", () => {
    const { result, rerender } = renderHook(({ v }) => useHasChanged(v), { initialProps: { v: "a" } });
    expect(result.current).toBe(false);
    rerender({ v: "a" });
    expect(result.current).toBe(false);
  });

  it("is true after a change, and after changing back", () => {
    const { result, rerender } = renderHook(({ v }) => useHasChanged(v), { initialProps: { v: "a" } });
    rerender({ v: "b" });
    expect(result.current).toBe(true);
    rerender({ v: "a" });
    expect(result.current).toBe(true);
  });
});
