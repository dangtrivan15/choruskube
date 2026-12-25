import { Children, isValidElement } from "react";
import { cn } from "@/lib/utils";

export interface MetaLineProps {
  /** One fact per child. A fact component that may render null is gated by its caller (`cond && <X />`), or its dot would stay. */
  children: React.ReactNode;
  className?: string;
  "data-testid"?: string;
  "aria-label"?: string;
}

/** Muted, dot-separated facts as one list; renders nothing when there is no fact. */
export function MetaLine({ children, className, "data-testid": dataTestId, "aria-label": ariaLabel }: MetaLineProps) {
  const facts = Children.toArray(children);
  if (facts.length === 0) return null;
  return (
    <ul
      data-slot="meta-line"
      data-testid={dataTestId}
      aria-label={ariaLabel}
      className={cn("flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground", className)}
    >
      {/* An element keeps the key of its slot in the caller's JSX, so a fact that appears earlier
          never remounts a later one and drops its state (an open dialog, say). */}
      {facts.map((fact, i) => (
        <li key={isValidElement(fact) ? (fact.key ?? i) : i} className="flex min-w-0 items-center gap-2">
          {i > 0 && <span aria-hidden="true">·</span>}
          {fact}
        </li>
      ))}
    </ul>
  );
}
