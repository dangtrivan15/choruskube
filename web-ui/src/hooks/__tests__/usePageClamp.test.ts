import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { usePageClamp } from "../usePageClamp";

describe("usePageClamp", () => {
  it("moves to the last page when the list shrinks under it", () => {
    const onPageChange = vi.fn();
    renderHook(() => usePageClamp({ number: 2, totalPages: 2 }, onPageChange));
    expect(onPageChange).toHaveBeenCalledWith(1);
  });

  it("stays on a page that exists", () => {
    const onPageChange = vi.fn();
    renderHook(() => usePageClamp({ number: 1, totalPages: 2 }, onPageChange));
    renderHook(() => usePageClamp(undefined, onPageChange));
    renderHook(() => usePageClamp({ number: 0, totalPages: 0 }, onPageChange));
    expect(onPageChange).not.toHaveBeenCalled();
  });

  it("an emptied list goes back to the first page", () => {
    const onPageChange = vi.fn();
    renderHook(() => usePageClamp({ number: 3, totalPages: 0 }, onPageChange));
    expect(onPageChange).toHaveBeenCalledWith(0);
  });
});
