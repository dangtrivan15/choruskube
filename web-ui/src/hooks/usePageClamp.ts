import { useEffect } from "react";

/** Moves back to the last page that exists when the list shrinks under the page being shown. */
export function usePageClamp(
  page: { number: number; totalPages: number } | undefined,
  onPageChange: (page: number) => void,
): void {
  const n = page?.number;
  const t = page?.totalPages;
  useEffect(() => {
    if (n === undefined || t === undefined) return;
    if (n > 0 && n >= Math.max(t, 1)) onPageChange(Math.max(t - 1, 0));
  }, [n, t, onPageChange]);
}
