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
  /** A sentence under the title. */
  description?: ReactNode;
  /** Muted facts under the title. */
  meta?: ReactNode;
  /** Controls that filter or order the page, on their own row under the title. */
  toolbar?: ReactNode;
  /** Stagger position of the header's page enter; omitted, the header does not rise. */
  enterIndex?: number;
  /** For an item's own title, which may hold a word wider than the row: beside a few actions it takes the
   *  width they leave and breaks only such a word, and the actions keep one row. */
  titleYields?: boolean;
}

const SLOT = "flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground";

export default function PageHeader({
  title,
  "data-testid": testId,
  children,
  breadcrumb,
  description,
  meta,
  toolbar,
  enterIndex,
  titleYields,
}: PageHeaderProps) {
  const bare = !breadcrumb && !description && !meta && !toolbar;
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
        // Beside actions a title keeps its longest word, so a short one never splits as the row shrinks;
        // a yielding title shrinks instead, and breaking anywhere changes only its minimum width.
        className={cn(
          titleYields ? "min-w-0 wrap-anywhere" : "break-words",
          "text-[19px] leading-snug font-[650] tracking-[-0.01em]",
          !titleYields && !children && "min-w-0",
        )}
      >
        {title}
      </h1>
      {children && (
        // `flex-wrap`, not a single row: several pages put a navigation control, filters, and a
        // primary action side by side here, which cannot fit a phone's width. Without wrapping the
        // row simply overflows the viewport and takes the whole document into horizontal scroll,
        // since nothing in this column establishes a scroll container of its own.
        <div className={cn("flex flex-wrap items-center gap-2 empty:hidden", titleYields && "md:shrink-0")}>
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
      {description && (
        <p data-slot="page-header-description" className="text-sm text-muted-foreground">
          {description}
        </p>
      )}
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
