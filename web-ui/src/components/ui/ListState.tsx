import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import EmptyState, { type EmptyStateProps } from "@/components/ui/EmptyState";
import ErrorAlert from "@/components/ui/ErrorAlert";
import { Skeleton } from "@/components/ui/skeleton";
import { TableEmptyRow } from "@/components/ui/table";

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
  "data-testid": testId,
}: {
  label: string;
  "data-testid"?: string;
}) {
  return (
    <div
      role="status"
      data-testid={testId}
      className="flex items-center gap-2 py-4 text-sm text-muted-foreground"
    >
      <Loader2 aria-hidden className="size-4 animate-spin" />
      {label}
    </div>
  );
}

export interface ListStateProps {
  status: ListStatus;
  loading?: ReactNode;
  error?: string;
  onRetry?: () => void;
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
  onRetry?: () => void;
}) {
  return (
    <TableEmptyRow colSpan={colSpan}>
      <div className="space-y-2">
        <ErrorAlert message={message} />
        {onRetry && (
          <Button variant="ghost" size="sm" onClick={onRetry}>
            Retry
          </Button>
        )}
      </div>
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
    return (
      <div className="space-y-2" data-testid={errorTestId}>
        <ErrorAlert message={error} />
        {onRetry && (
          <Button variant="ghost" size="sm" onClick={onRetry}>
            Retry
          </Button>
        )}
      </div>
    );
  }
  if (status === "empty") return empty ? <EmptyState {...empty} /> : null;
  return <>{children}</>;
}
