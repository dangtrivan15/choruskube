import { useState } from "react";
import { Link } from "react-router";
import { useAllTasks } from "@/hooks/useTasks";
import { usePageEnter } from "@/hooks/usePageEnter";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import { enterStyle } from "@/lib/motion";
import { storyRunFact } from "@/lib/storyRuns";
import type { PaginationParams } from "@/lib/types";
import { ListRow } from "@/components/ui/ListRow";
import { listStatus } from "@/components/ui/ListState";
import { MetaLine } from "@/components/ui/MetaLine";
import { PagedList } from "@/components/ui/PagedList";
import { RelativeTime } from "@/components/ui/RelativeTime";
import TruncatedText from "@/components/ui/TruncatedText";
import RunStatusBadge from "@/components/runs/RunStatusBadge";
import { SoftwareProjectFact } from "@/components/software-projects/SoftwareProjectFact";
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
  const pageEnter = usePageEnter(status !== "loading");

  return (
    <PageShell fill {...pageEnter}>
      <PageHeader title="Roadmap" data-testid="task-list-heading" enterIndex={0}>
        <RoadmapViewControls level="task" view="list" />
      </PageHeader>

      <PagedList
        data-testid="task-list"
        status={status}
        error="Failed to load tasks."
        onRetry={() => refetch()}
        empty={{ title: "No tasks yet. Open a Story to create one.", "data-testid": "task-list-empty" }}
        page={pageData}
        onPageChange={setPage}
      >
        {tasks?.map((task, i) => (
          <ListRow key={task.id} data-testid="task-item" className="motion-enter" style={enterStyle(1 + i)}>
            <Link to={`/tasks/${task.id}`} className="min-w-0 flex-1">
              <TruncatedText as="div" className="font-medium text-sm">
                {task.title}
              </TruncatedText>
              <MetaLine className="mt-1" data-testid="task-item-meta">
                <TaskStatusBadge status={task.status} />
                {task.storyRun && <span data-testid="task-run-state">{storyRunFact(task.storyRun)}</span>}
                {task.latestRunStatus && <RunStatusBadge status={task.latestRunStatus} />}
                <SoftwareProjectFact project={task.softwareProject} data-testid="task-item-project" />
                <RelativeTime date={task.createdAt} />
              </MetaLine>
            </Link>
          </ListRow>
        ))}
      </PagedList>
    </PageShell>
  );
}
