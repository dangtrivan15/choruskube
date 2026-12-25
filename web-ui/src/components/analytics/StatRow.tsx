import type { ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export interface Stat {
  key: string;
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  "data-testid"?: string;
}

const COLUMNS = {
  3: "grid-cols-3",
  6: "grid-cols-2 sm:grid-cols-3 lg:grid-cols-6",
} as const;

export function StatRow({
  stats,
  columns,
  "aria-label": ariaLabel,
  "data-testid": testId,
}: {
  stats: readonly Stat[];
  columns: 3 | 6;
  /** Omit when a section already names the row. */
  "aria-label"?: string;
  "data-testid"?: string;
}) {
  return (
    <dl aria-label={ariaLabel} data-testid={testId} className={cn("grid gap-x-6 gap-y-4", COLUMNS[columns])}>
      {stats.map((s) => (
        <div key={s.key} data-testid={s["data-testid"]} className="min-w-0">
          <dt className="truncate text-xs text-muted-foreground">{s.label}</dt>
          <dd className="mt-0.5 text-2xl font-semibold tracking-tight tabular-nums">
            {s.value}
            {s.detail != null && (
              <>
                {" "}
                <span className="text-sm font-normal text-muted-foreground">{s.detail}</span>
              </>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function StatRowSkeleton({ count, columns }: { count: number; columns: 3 | 6 }) {
  return (
    <div className={cn("grid gap-x-6 gap-y-4", COLUMNS[columns])}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="min-w-0">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="mt-1.5 h-7 w-12" />
        </div>
      ))}
    </div>
  );
}
