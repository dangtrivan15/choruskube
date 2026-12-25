import type { ReactNode } from "react";
import { enterStyle } from "@/lib/motion";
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
  /** Controls that filter or order the page, on their own row under the title. */
  toolbar?: ReactNode;
  /** Stagger position of the header's page enter; omitted, the header does not rise. */
  enterIndex?: number;
}

const SLOT = "flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground";

export default function PageHeader({
  title,
  "data-testid": testId,
  children,
  breadcrumb,
  meta,
  toolbar,
  enterIndex,
}: PageHeaderProps) {
  const bare = !breadcrumb && !meta && !toolbar;
  const rise = enterIndex === undefined ? undefined : enterStyle(enterIndex);
  const row = (
    <div
      data-slot="page-header-row"
      className={cn(
        "flex flex-col gap-2 md:flex-row md:items-start md:justify-between",
        bare && rise && "motion-enter",
      )}
      style={bare ? rise : undefined}
    >
      <h1
        data-testid={testId}
        // The title shrinks beside the actions and breaks only a word that cannot fit; a short title
        // still wraps at its spaces, because breaking anywhere changes only its minimum width.
        className={cn("min-w-0 wrap-anywhere text-[19px] leading-snug font-[650] tracking-[-0.01em]")}
      >
        {title}
      </h1>
      {children && (
        // `flex-wrap`, not a single row: several pages put a navigation control, filters, and a
        // primary action side by side here, which cannot fit a phone's width. Without wrapping the
        // row simply overflows the viewport and takes the whole document into horizontal scroll,
        // since nothing in this column establishes a scroll container of its own.
        <div className="flex flex-wrap items-center gap-2 empty:hidden">
          {children}
        </div>
      )}
    </div>
  );

  if (bare) return row;

  return (
    <div
      data-slot="page-header"
      className={cn("flex min-w-0 flex-col gap-1.5", rise && "motion-enter")}
      style={rise}
    >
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
      {toolbar && (
        <div data-slot="page-header-toolbar" className="flex min-w-0 flex-wrap items-center gap-2 pt-1.5">
          {toolbar}
        </div>
      )}
    </div>
  );
}
