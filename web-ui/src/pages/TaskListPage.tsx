import { useState } from "react";
import { Link } from "react-router";
import { formatDistanceToNow } from "date-fns";
import { GitBranch, Layers } from "lucide-react";
import { useAllTasks } from "@/hooks/useTasks";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import type { PaginationParams } from "@/lib/types";
import { ListRow } from "@/components/ui/ListRow";
import { Skeleton } from "@/components/ui/skeleton";
import { ListState, listStatus } from "@/components/ui/ListState";
import TruncatedText from "@/components/ui/TruncatedText";
import Pagination from "@/components/ui/Pagination";
import RunStatusBadge from "@/components/runs/RunStatusBadge";
import TaskStatusBadge from "@/components/roadmap/TaskStatusBadge";
import RoadmapViewControls from "@/components/roadmap/RoadmapViewControls";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";

const PAGE_SIZE = 20;

/**
 * Task list — every Task in the org, the Task-level counterpart of `RoadmapPage`'s Epic list and
 * the flat reading of the same items the Task Board arranges by status. Backed by the same
 * org-wide `GET /tasks` listing the board already uses, so this page adds a view, not an endpoint.
 *
 * No "Ready to start" filter and no readiness badge: `useAllTasks` has no readiness parameter, and
 * the listing endpoint's shared mapper leaves `TaskResponse.readiness` null, so a badge here could
 * never show a value — the same reason `TaskBoardCard` omits one.
 */
export default function TaskListPage() {
  const [page, setPage] = useState(0);
  const pagination: PaginationParams = { page, size: PAGE_SIZE };
  const { data: pageData, isLoading, isError, refetch } = useAllTasks(undefined, pagination);
  const tasks = pageData?.content;
  const status = listStatus({ isLoading, isError, data: pageData }, tasks?.length === 0);
  useRoadmapSubscription();

  return (
    <PageShell fill>
      <PageHeader title="Tasks" data-testid="task-list-heading">
        <RoadmapViewControls level="task" view="list" />
      </PageHeader>

      <div data-testid="task-list" className="mt-4 flex-1 overflow-y-auto">
        <ListState
          status={status}
          loading={
            <>
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="p-3">
                  <Skeleton className="h-4 w-3/4 mb-2" />
                  <Skeleton className="h-3 w-1/3" />
                </div>
              ))}
            </>
          }
          error="Failed to load tasks."
          onRetry={() => refetch()}
          empty={{ title: "No tasks yet. Open a Story to create one.", "data-testid": "task-list-empty" }}
        >
          {tasks?.map((task) => {
            const sp = task.softwareProject;
            const Icon = sp.type === "repo_group" ? Layers : GitBranch;
            return (
              <ListRow key={task.id} data-testid="task-item">
                <Link to={`/tasks/${task.id}`} className="min-w-0 flex-1">
                  <TruncatedText as="div" className="font-medium text-sm">
                    {task.title}
                  </TruncatedText>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <TaskStatusBadge status={task.status} storyRun={task.storyRun} />
                    {task.latestRunStatus && <RunStatusBadge status={task.latestRunStatus} />}
                    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                      <Icon className="size-3" />
                      {sp.name}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {formatDistanceToNow(new Date(task.createdAt), { addSuffix: true })}
                    </span>
                  </div>
                </Link>
              </ListRow>
            );
          })}
        </ListState>
      </div>

      {pageData && (
        <div className="p-2">
          <Pagination page={pageData.number} totalPages={pageData.totalPages} onPageChange={setPage} />
        </div>
      )}
    </PageShell>
  );
}
