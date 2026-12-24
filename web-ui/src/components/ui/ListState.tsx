import { useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import EmptyState, { type EmptyStateProps } from "@/components/ui/EmptyState";
import ErrorAlert from "@/components/ui/ErrorAlert";
import { Skeleton } from "@/components/ui/skeleton";
import { TableEmptyRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

export type ListStatus = "loading" | "error" | "empty" | "ready";

// Loading beats error, error beats empty: a failed load never reads as empty.
// Error needs no cached data, so a failed background refetch keeps the rows already shown.
export function listStatus(
  query: { isLoading: boolean; isError: boolean; data: unknown },
  isEmpty: boolean,
): ListStatus {
  if (query.isLoading) return "loading";
  if (query.isError && query.data === undefined) return "error";
  if (isEmpty) return "empty";
  return "ready";
}

export function InlineLoading({
  label,
  className,
  "data-testid": testId,
}: {
  label: string;
  className?: string;
  "data-testid"?: string;
}) {
  return (
    <div
      role="status"
      data-testid={testId}
      className={cn("flex items-center gap-2 py-4 text-sm text-muted-foreground", className)}
    >
      <Loader2 aria-hidden className="size-4 animate-spin" />
      {label}
    </div>
  );
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof value === "object" && value !== null && "then" in value && typeof value.then === "function";
}

// An errored query stays errored while its refetch backs off, so only this button can show
// that a retry is running: it waits on whatever promise onRetry returns.
function ErrorWithRetry({
  message,
  onRetry,
  className,
  "data-testid": testId,
}: {
  message: string;
  onRetry?: () => unknown;
  className?: string;
  "data-testid"?: string;
}) {
  const [retrying, setRetrying] = useState(false);

  function retry() {
    const result = onRetry?.();
    if (!isThenable(result)) return;
    setRetrying(true);
    const settle = () => setRetrying(false);
    result.then(settle, settle);
  }

  return (
    <div className={cn("space-y-2", className)} data-testid={testId}>
      <ErrorAlert message={message} />
      {onRetry && (
        <Button variant="ghost" size="sm" disabled={retrying} onClick={retry}>
          {retrying ? "Retrying…" : "Retry"}
        </Button>
      )}
    </div>
  );
}

export interface ListStateProps {
  status: ListStatus;
  loading?: ReactNode;
  error?: string;
  onRetry?: () => unknown;
  errorTestId?: string;
  // Omit when an empty list shows nothing at all.
  empty?: EmptyStateProps;
  children?: ReactNode;
}

// A failed table load: the same alert and Retry as ListState's error, inside one table row.
export function TableErrorRow({
  colSpan,
  message,
  onRetry,
}: {
  colSpan: number;
  message: string;
  onRetry?: () => unknown;
}) {
  return (
    <TableEmptyRow colSpan={colSpan}>
      {/* The cell centres and never wraps; a callout reads left-aligned and wraps a long message. */}
      <ErrorWithRetry className="text-left whitespace-normal" message={message} onRetry={onRetry} />
    </TableEmptyRow>
  );
}

export function ListState({
  status,
  loading,
  error = "Failed to load.",
  onRetry,
  errorTestId,
  empty,
  children,
}: ListStateProps) {
  if (status === "loading") {
    return (
      loading ?? (
        <div className="space-y-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      )
    );
  }
  if (status === "error") {
    return <ErrorWithRetry message={error} onRetry={onRetry} data-testid={errorTestId} />;
  }
  if (status === "empty") return empty ? <EmptyState {...empty} /> : null;
  return <>{children}</>;
}
