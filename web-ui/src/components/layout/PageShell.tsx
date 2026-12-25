import type { ReactNode } from "react";
import type { PageEnterMode } from "@/hooks/usePageEnter";
import { cn } from "@/lib/utils";

interface PageShellProps {
  children: ReactNode;
  spacing?: "normal" | "relaxed";
  /** A full-height flex column whose children own their gaps (lists, boards, canvases). */
  fill?: boolean;
  /** `narrow` caps the measure at `max-w-3xl`, for detail pages. */
  width?: "full" | "narrow";
  /** From `usePageEnter`: tells descendants whether the page rises, appears at once, or has settled. */
  "data-page-enter"?: PageEnterMode;
}

export default function PageShell({
  children,
  spacing = "normal",
  fill = false,
  width = "full",
  "data-page-enter": pageEnter,
}: PageShellProps) {
  const spacingClass = spacing === "relaxed" ? "space-y-6" : "space-y-4";
  return (
    <div
      data-slot="page-shell"
      data-page-enter={pageEnter}
      className={cn(
        "min-w-0 p-4 md:p-6",
        fill ? "flex h-full flex-col" : spacingClass,
        width === "narrow" && "max-w-3xl",
      )}
    >
      {children}
    </div>
  );
}
