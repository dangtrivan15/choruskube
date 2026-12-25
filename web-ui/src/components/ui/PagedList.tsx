import type { ReactNode } from "react";
import type { EmptyStateProps } from "@/components/ui/EmptyState";
import { ListState, type ListStatus } from "@/components/ui/ListState";
import Pagination from "@/components/ui/Pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { usePageClamp } from "@/hooks/usePageClamp";
import { cn } from "@/lib/utils";

export interface PagedListProps {
  /** On the scroll region. */
  "data-testid": string;
  status: ListStatus;
  error: string;
  onRetry: () => unknown;
  errorTestId?: string;
  empty: EmptyStateProps;
  loading?: ReactNode;
  /** The server's page. */
  page: { number: number; totalPages: number } | undefined;
  onPageChange: (page: number) => void;
  className?: string;
  /** The rows, already keyed and staggered by the page. */
  children: ReactNode;
}

function TitleAndMetaSkeletons() {
  return (
    <>
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="p-3">
          <Skeleton className="mb-2 h-4 w-3/4" />
          <Skeleton className="h-3 w-1/3" />
        </div>
      ))}
    </>
  );
}

// The end padding is a row's rise; a list that shrinks under its page moves back to its last page,
// so a decided or deleted last item never strands an empty page with no pagination.
export function PagedList({
  "data-testid": testId,
  status,
  error,
  onRetry,
  errorTestId,
  empty,
  loading,
  page,
  onPageChange,
  className,
  children,
}: PagedListProps) {
  usePageClamp(page, onPageChange);
  return (
    <>
      <div data-testid={testId} data-slot="paged-list" className={cn("mt-4 flex-1 overflow-y-auto pb-2.5", className)}>
        <ListState
          status={status}
          loading={loading ?? <TitleAndMetaSkeletons />}
          error={error}
          onRetry={onRetry}
          errorTestId={errorTestId}
          empty={empty}
        >
          {children}
        </ListState>
      </div>
      {page && page.totalPages > 1 && (
        <div className="p-2">
          <Pagination page={page.number} totalPages={page.totalPages} onPageChange={onPageChange} />
        </div>
      )}
    </>
  );
}
