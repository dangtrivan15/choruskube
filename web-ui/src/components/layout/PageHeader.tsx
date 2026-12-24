import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface PageHeaderProps {
  title: string;
  "data-testid"?: string;
  /** The page's actions. */
  children?: ReactNode;
  /** Above the title. */
  breadcrumb?: ReactNode;
  /** Muted facts under the title. */
  meta?: ReactNode;
}

const SLOT = "flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground";

export default function PageHeader({
  title,
  "data-testid": testId,
  children,
  breadcrumb,
  meta,
}: PageHeaderProps) {
  const row = (
    <div
      data-slot="page-header-row"
      className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between"
    >
      <h1
        data-testid={testId}
        // Beside actions the h1 keeps its min-content width, so a short title wraps at spaces, not
        // mid-word; alone it must shrink, or one long word overflows the row from md up.
        className={cn(
          "break-words text-[19px] leading-snug font-[650] tracking-[-0.01em]",
          !children && "min-w-0",
        )}
      >
        {title}
      </h1>
      {children && (
        // `flex-wrap`, not a single row: several pages put a navigation control, filters, and a
        // primary action side by side here, which cannot fit a phone's width. Without wrapping the
        // row simply overflows the viewport and takes the whole document into horizontal scroll,
        // since nothing in this column establishes a scroll container of its own.
        <div className="flex flex-wrap items-center gap-2">
          {children}
        </div>
      )}
    </div>
  );

  if (!breadcrumb && !meta) return row;

  return (
    <div data-slot="page-header" className="flex min-w-0 flex-col gap-1.5">
      {breadcrumb && (
        <div data-slot="page-header-breadcrumb" className={SLOT}>
          {breadcrumb}
        </div>
      )}
      {row}
      {meta && (
        <div data-slot="page-header-meta" className={SLOT}>
          {meta}
        </div>
      )}
    </div>
  );
}
