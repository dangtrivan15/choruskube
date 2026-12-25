import type { ReactNode } from "react";
import { ListState, listStatus } from "@/components/ui/ListState";
import { SectionHeading } from "@/components/ui/SectionHeading";
import { cn } from "@/lib/utils";
import { enterStyle } from "@/lib/motion";

export interface SectionQuery {
  isLoading: boolean;
  isError: boolean;
  data: unknown;
  isPlaceholderData?: boolean;
  refetch?: () => unknown;
}

export interface AnalyticsSectionProps {
  title: string;
  "data-testid": string;
  query: SectionQuery;
  error: string;
  loading: ReactNode;
  badge?: ReactNode;
  /** Omitted: the section does not rise on its own, because a grid wrapper does. */
  enterIndex?: number;
  /** Shown when ready; the caller gates on data. */
  children?: ReactNode;
}

export function AnalyticsSection({
  title,
  "data-testid": testId,
  query,
  error,
  loading,
  badge,
  enterIndex,
  children,
}: AnalyticsSectionProps) {
  const busy = !!query.isPlaceholderData;
  const heading = <SectionHeading as="h2">{title}</SectionHeading>;
  return (
    <section
      data-testid={testId}
      data-slot="analytics-section"
      className={cn("min-w-0 space-y-3", enterIndex !== undefined && "motion-enter")}
      style={enterIndex !== undefined ? enterStyle(enterIndex) : undefined}
    >
      {badge ? (
        <div className="flex flex-wrap items-center gap-2">
          {heading}
          {badge}
        </div>
      ) : (
        heading
      )}
      {/* aria-busy marks a body still showing the previous period; it takes no dim, which would drop its text below AA. */}
      <div data-slot="analytics-section-body" aria-busy={busy || undefined}>
        <ListState
          status={listStatus(query, false)}
          loading={loading}
          error={error}
          onRetry={() => query.refetch?.()}
          errorTestId={`${testId}-error`}
        >
          {children}
        </ListState>
      </div>
    </section>
  );
}
