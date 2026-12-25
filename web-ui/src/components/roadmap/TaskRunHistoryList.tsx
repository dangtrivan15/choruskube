import { Link } from "react-router";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ListRow } from "@/components/ui/ListRow";
import { ListState, listStatus } from "@/components/ui/ListState";
import { Skeleton } from "@/components/ui/skeleton";
import { runTitle } from "@/lib/runTitle";
import type { RunSummary } from "@/lib/types";

interface Props {
  runs: RunSummary[] | undefined;
  isLoading: boolean;
  isError?: boolean;
  onRetry?: () => unknown;
}

/**
 * Renders a Task's full run history (its own runs and the story runs that
 * held it, newest first), not just the latest one.
 */
export default function TaskRunHistoryList({ runs, isLoading, isError = false, onRetry }: Props) {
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
          {runs?.map((run) => (
            <ListRow key={run.id} render={<li />} data-testid="task-run-history-item">
              <div className="min-w-0">
                <Link
                  to={`/runs/${run.id}`}
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
                >
                  <ExternalLink className="size-3.5" />
                  {runTitle(run)}
                </Link>
                <div className="mt-1 text-xs text-muted-foreground">
                  <RelativeTime date={run.createdAt} />
                  {run.storySpecVersion != null && (
                    <>
                      {" · "}
                      <span data-testid="task-run-history-spec-version">
                        planned against spec v{run.storySpecVersion}
                      </span>
                    </>
                  )}
                </div>
              </div>
              <Badge variant="outline" data-testid="task-run-history-status">
                {run.status}
              </Badge>
            </ListRow>
          ))}
        </ul>
      </ListState>
    </div>
  );
}
