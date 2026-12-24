import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface PageShellProps {
  children: ReactNode;
  spacing?: "normal" | "relaxed";
  /** A full-height flex column whose children own their gaps (lists, boards, canvases). */
  fill?: boolean;
  /** `narrow` caps the measure at `max-w-3xl`, for detail pages. */
  width?: "full" | "narrow";
}

export default function PageShell({
  children,
  spacing = "normal",
  fill = false,
  width = "full",
}: PageShellProps) {
  const spacingClass = spacing === "relaxed" ? "space-y-6" : "space-y-4";
  return (
    <div
      data-slot="page-shell"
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
