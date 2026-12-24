import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type EmptyStateVariant = "block" | "compact" | "inline";

export interface EmptyStateProps {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  variant?: EmptyStateVariant;
  className?: string;
  "data-testid"?: string;
}

export default function EmptyState({
  icon,
  title,
  description,
  action,
  variant = "block",
  className,
  "data-testid": testId,
}: EmptyStateProps) {
  if (variant === "inline") {
    return (
      <p data-testid={testId} className={cn("text-sm text-muted-foreground", className)}>
        {title}
        {description && <span>{description}</span>}
      </p>
    );
  }

  if (variant === "compact") {
    return (
      <div
        data-testid={testId}
        className={cn("rounded-md bg-well p-4 text-center text-xs text-muted-foreground", className)}
      >
        <p>{title}</p>
        {description && <p className="mt-1">{description}</p>}
        {action && <div className="mt-4">{action}</div>}
      </div>
    );
  }

  return (
    <div
      data-testid={testId}
      className={cn(
        "flex flex-col items-center justify-center rounded-lg bg-well px-6 py-8 text-center",
        className,
      )}
    >
      {icon && <div className="mb-3 text-muted-foreground/40">{icon}</div>}
      <p className="text-sm font-medium text-muted-foreground">{title}</p>
      {description && (
        <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
