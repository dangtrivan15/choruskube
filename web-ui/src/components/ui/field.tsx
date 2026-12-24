import * as React from "react";
import { cn } from "@/lib/utils";
import { Label, type LabelVariant } from "@/components/ui/label";

export interface FieldProps {
  label: React.ReactNode;
  htmlFor: string;
  required?: boolean;
  description?: React.ReactNode;
  orientation?: "vertical" | "horizontal";
  labelVariant?: LabelVariant;
  className?: string;
  children: React.ReactNode;
}

export function fieldHintId(htmlFor: string): string {
  return `${htmlFor}-hint`;
}

export function Field({
  label,
  htmlFor,
  required,
  description,
  orientation = "vertical",
  labelVariant,
  className,
  children,
}: FieldProps) {
  const labelEl = (
    <Label htmlFor={htmlFor} required={required} variant={labelVariant}>
      {label}
    </Label>
  );
  const hint = description != null && (
    <p id={fieldHintId(htmlFor)} className="text-xs text-muted-foreground">
      {description}
    </p>
  );
  return (
    <div data-slot="field" className={cn("flex flex-col gap-1", className)}>
      {orientation === "horizontal" ? (
        <div className="flex items-center gap-2">
          {children}
          {labelEl}
        </div>
      ) : (
        <>
          {labelEl}
          {children}
        </>
      )}
      {hint}
    </div>
  );
}
