import * as React from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

export type CheckboxProps = Omit<React.ComponentProps<"input">, "type">;

export function Checkbox({ className, ...props }: CheckboxProps) {
  return (
    <span
      data-slot="checkbox"
      className={cn("relative inline-grid size-4 shrink-0 place-items-center align-middle", className)}
    >
      <input
        type="checkbox"
        className="peer col-start-1 row-start-1 size-4 appearance-none rounded-sm border border-input bg-transparent checked:border-primary checked:bg-primary disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive"
        {...props}
      />
      <Check
        aria-hidden
        className="pointer-events-none col-start-1 row-start-1 size-3 text-primary-foreground opacity-0 peer-checked:opacity-100"
      />
    </span>
  );
}
