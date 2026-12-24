import * as React from "react";
import { cn } from "@/lib/utils";
import { sectionHeadingVariants } from "./SectionHeading";

export type LabelVariant = "default" | "plain" | "eyebrow" | "muted";

const VARIANT_CLASSES: Record<LabelVariant, string> = {
  default: "text-sm font-medium",
  plain: "text-sm",
  eyebrow: sectionHeadingVariants({ variant: "label" }),
  muted: "text-xs text-muted-foreground",
};

export interface LabelProps extends React.ComponentProps<"label"> {
  variant?: LabelVariant;
  required?: boolean;
}

export function Label({ variant = "default", required, className, children, ...props }: LabelProps) {
  return (
    <label data-slot="label" className={cn(VARIANT_CLASSES[variant], className)} {...props}>
      {children}
      {required && (
        <>
          {" "}
          <span className="text-destructive">*</span>
        </>
      )}
    </label>
  );
}
