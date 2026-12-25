import { Link } from "react-router";
import AutopilotRunBadge from "@/components/runs/AutopilotRunBadge";
import RunStatusBadge from "@/components/runs/RunStatusBadge";
import { ListRow } from "@/components/ui/ListRow";
import { ListState, listStatus } from "@/components/ui/ListState";
import { MetaLine } from "@/components/ui/MetaLine";
import Pagination from "@/components/ui/Pagination";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { Skeleton } from "@/components/ui/skeleton";
import TruncatedText from "@/components/ui/TruncatedText";
import { usePageClamp } from "@/hooks/usePageClamp";
import { runTitle } from "@/lib/runTitle";
import type { RunSummary } from "@/lib/types";

const NOOP = () => {};

interface Props {
  runs: RunSummary[] | undefined;
  isLoading: boolean;
  isError?: boolean;
  onRetry?: () => unknown;
  /** The server's page of runs; Pagination sits under the rows when there is more than one. */
  page?: { number: number; totalPages: number };
  onPageChange?: (page: number) => void;
}

/**
 * Renders a Task's full run history (its own runs and the story runs that
 * held it, newest first), not just the latest one.
 */
export default function TaskRunHistoryList({
  runs,
  isLoading,
  isError = false,
  onRetry,
  page,
  onPageChange,
}: Props) {
  usePageClamp(page, onPageChange ?? NOOP);
  // The container carries a stable testid across all three states (loading /
  // empty / populated) so callers (e.g. the Roadmap Graph View detail panel)
  // can assert the run-history region rendered at all, independent of which
  // sub-state it's currently in — mirroring how other list/section
  // components in this app expose their outer container's testid.
  return (
    <div data-testid="task-run-history-list">
      <ListState
        status={listStatus({ isLoading, isError, data: runs }, !runs || runs.length === 0)}
        loading={
          <div className="space-y-2">
            {Array.from({ length: 2 }).map((_, i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        }
        error="Failed to load the run history."
        onRetry={onRetry}
        empty={{
          variant: "inline",
          title: "No runs yet. Start a run from the Story to deliver this Task.",
        }}
      >
        <ul>
          {runs?.map((run) => {
            const title = runTitle(run);
            return (
              <ListRow key={run.id} render={<li />} data-testid="task-run-history-item">
                <Link to={`/runs/${run.id}`} className="min-w-0 flex-1">
                  <TruncatedText as="div" data-testid="task-run-history-title" className="text-sm font-medium">
                    {title}
                  </TruncatedText>
                  <MetaLine className="mt-1" data-testid="task-run-history-meta">
                    <RunStatusBadge status={run.status} data-testid="task-run-history-status" />
                    {run.autopilotId != null && <AutopilotRunBadge autopilotId={run.autopilotId} />}
                    {title !== run.templateName && <span>{run.templateName}</span>}
                    {run.storySpecVersion != null && (
                      <span data-testid="task-run-history-spec-version">
                        planned against spec v{run.storySpecVersion}
                      </span>
                    )}
                    <RelativeTime
                      date={run.startedAt ?? run.createdAt}
                      prefix={run.startedAt ? "started" : "created"}
                    />
                  </MetaLine>
                </Link>
              </ListRow>
            );
          })}
        </ul>
      </ListState>
      {page && onPageChange && (
        <Pagination page={page.number} totalPages={page.totalPages} onPageChange={onPageChange} />
      )}
    </div>
  );
}
