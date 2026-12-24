import * as React from "react";
import { cva } from "class-variance-authority";
import { ChevronDown, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

export const sectionHeadingVariants = cva("", {
  variants: {
    variant: {
      label: "text-[11px] leading-4 font-semibold uppercase tracking-[0.04em] text-muted-foreground",
      title: "text-base font-semibold",
    },
  },
  defaultVariants: { variant: "label" },
});

export type SectionHeadingLevel = "h2" | "h3" | "h4" | "h5" | "h6";

export interface SectionHeadingProps extends Omit<React.ComponentProps<"h2">, "children"> {
  as: SectionHeadingLevel;
  variant?: "label" | "title";
  actions?: React.ReactNode;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  children: React.ReactNode;
}

export function SectionHeading({
  as: As,
  variant,
  actions,
  expanded,
  onExpandedChange,
  className,
  children,
  ...rest
}: SectionHeadingProps) {
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const heading = (
    <As data-slot="section-heading" className={cn(sectionHeadingVariants({ variant }), className)} {...rest}>
      {onExpandedChange ? (
        <button
          type="button"
          aria-expanded={!!expanded}
          onClick={() => onExpandedChange(!expanded)}
          className="flex w-full items-center gap-1.5 text-left [text-transform:inherit] hover:text-foreground"
        >
          <Chevron aria-hidden className="size-4 shrink-0" />
          {children}
        </button>
      ) : (
        children
      )}
    </As>
  );
  if (!actions) return heading;
  return (
    <div data-slot="section-heading-row" className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
      {heading}
      <div className="flex flex-wrap items-center gap-2">{actions}</div>
    </div>
  );
}
