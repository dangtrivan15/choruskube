import { useMemo } from "react";
import type { DragEndEvent } from "@dnd-kit/core";
import { useAllTasks, useUpdateTaskStatus, TASK_BOARD_PAGINATION } from "@/hooks/useTasks";
import { useActivityFeed } from "@/hooks/useActivityFeed";
import { showMutationToast } from "@/lib/toast-messages";
import { usePageEnter } from "@/hooks/usePageEnter";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import type { TaskResponse } from "@/lib/types";
import { ListState, listStatus } from "@/components/ui/ListState";
import { Skeleton } from "@/components/ui/skeleton";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import TaskBoardCard from "@/components/roadmap/TaskBoardCard";
import { Board, BoardColumn } from "@/components/ui/Board";
import RoadmapViewControls from "@/components/roadmap/RoadmapViewControls";

const TASK_STARTS_WITH_STORY_RUN =
  "A Task starts with its Story's run: start a run from the Story's page.";

const COLUMNS: { status: "backlog" | "in_progress" | "done"; label: string }[] = [
  { status: "backlog", label: "Backlog" },
  { status: "in_progress", label: "In Progress" },
  { status: "done", label: "Done" },
];

/**
 * Task Board — a Kanban view of Tasks grouped into columns by `status`.
 * Unlike the Epic board (which has its own `stage` field, independent of the
 * read-time `status` rollup), Task has no separate stage concept: the board's
 * columns map directly onto `TaskResponse.status`. Dragging a card to a new
 * column PATCHes the status via the existing validated-transition endpoint
 * (see useUpdateTaskStatus, which does not duplicate that server-side
 * whitelist); a drop back into the same column is a no-op and never calls
 * the mutation.
 */
export default function TaskBoardPage() {
  const boardQuery = useAllTasks(undefined, TASK_BOARD_PAGINATION);
  const { data: pageData, refetch } = boardQuery;
  const updateStatus = useUpdateTaskStatus();
  const { addEntry } = useActivityFeed();
  useRoadmapSubscription();
  const boardStatus = listStatus(boardQuery, false);
  const pageEnter = usePageEnter(boardStatus !== "loading");

  const tasks = pageData?.content;
  const byStatus = useMemo(() => {
    const groups: Record<"backlog" | "in_progress" | "done", TaskResponse[]> = {
      backlog: [],
      in_progress: [],
      done: [],
    };
    const knownStatuses = new Set(COLUMNS.map((c) => c.status));
    for (const task of tasks ?? []) {
      // `status` (work_item_status) is a Postgres enum extended via `ALTER TYPE ... ADD
      // VALUE` (see CLAUDE.md); a value the backend has already shipped but this build
      // predates (e.g. mid rolling-deploy) must not crash the whole app — skip it from
      // the board rather than indexing `groups` with an unrecognized key.
      if (!knownStatuses.has(task.status)) {
        console.warn(`Task Board: skipping task ${task.id} with unrecognized status "${task.status}"`);
        continue;
      }
      groups[task.status].push(task);
    }
    return groups;
  }, [tasks]);

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over) return;

    const targetStatus = over.id as "backlog" | "in_progress" | "done";
    const currentStatus = active.data.current?.status as "backlog" | "in_progress" | "done" | undefined;
    // A drop back into the task's own column must not call the mutation.
    if (!currentStatus || currentStatus === targetStatus) return;

    // The server refuses a public Task start; say how one starts instead of sending a doomed PATCH.
    if (currentStatus === "backlog" && targetStatus === "in_progress") {
      addEntry(showMutationToast(TASK_STARTS_WITH_STORY_RUN, "info"));
      return;
    }

    updateStatus.mutate({ id: String(active.id), status: targetStatus });
  }

  return (
    <PageShell fill {...pageEnter}>
      <PageHeader title="Roadmap" data-testid="task-board-heading" enterIndex={0}>
        <RoadmapViewControls level="task" view="board" />
      </PageHeader>

      <div className="mt-4 flex min-h-0 flex-1 flex-col">
        <ListState
          status={boardStatus}
          error="Failed to load the board."
          onRetry={() => refetch()}
          loading={
            <div className="flex min-h-0 flex-1 gap-4">
              {COLUMNS.map((c) => (
                <Skeleton key={c.status} className="h-full flex-1" />
              ))}
            </div>
          }
        >
          <Board data-testid="task-board" enterIndex={1} onDragEnd={handleDragEnd}>
            {COLUMNS.map((c) => (
              <BoardColumn
                key={c.status}
                id={c.status}
                title={c.label}
                count={byStatus[c.status].length}
                emptyTitle="No tasks"
              >
                {byStatus[c.status].map((task) => (
                  <TaskBoardCard key={task.id} task={task} />
                ))}
              </BoardColumn>
            ))}
          </Board>
        </ListState>
      </div>
    </PageShell>
  );
}
