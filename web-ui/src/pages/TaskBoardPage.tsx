import type { DragEndEvent } from "@dnd-kit/core";
import { useUpdateTaskStatus } from "@/hooks/useTasks";
import { boardStatus as combineStatus, useBoardColumn, type BoardColumnState } from "@/hooks/useBoardColumn";
import { useActivityFeed } from "@/hooks/useActivityFeed";
import { showMutationToast } from "@/lib/toast-messages";
import { usePageEnter } from "@/hooks/usePageEnter";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import type { TaskResponse } from "@/lib/types";
import { ListState } from "@/components/ui/ListState";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import TaskBoardCard from "@/components/roadmap/TaskBoardCard";
import { Board, BoardColumn, BoardSkeleton } from "@/components/ui/Board";
import RoadmapViewControls from "@/components/roadmap/RoadmapViewControls";

const TASK_STARTS_WITH_STORY_RUN =
  "A Task starts with its Story's run: start a run from the Story's page.";

type TaskStatus = "backlog" | "in_progress" | "done";

const COLUMNS: { status: TaskStatus; label: string }[] = [
  { status: "backlog", label: "Backlog" },
  { status: "in_progress", label: "In Progress" },
  { status: "done", label: "Done" },
];

/**
 * Task Board — a Kanban view of Tasks, one column per `status`, each loading its own pages.
 * Unlike the Epic board (which has its own `stage` field, independent of the
 * read-time `status` rollup), Task has no separate stage concept: the board's
 * columns map directly onto `TaskResponse.status`. Dragging a card to a new
 * column PATCHes the status via the existing validated-transition endpoint
 * (see useUpdateTaskStatus, which does not duplicate that server-side
 * whitelist); a drop back into the same column is a no-op and never calls
 * the mutation.
 */
export default function TaskBoardPage() {
  const columns: Record<TaskStatus, BoardColumnState<TaskResponse>> = {
    backlog: useBoardColumn<TaskResponse>("tasks", "backlog"),
    in_progress: useBoardColumn<TaskResponse>("tasks", "in_progress"),
    done: useBoardColumn<TaskResponse>("tasks", "done"),
  };
  const queries = COLUMNS.map((c) => columns[c.status].query);
  const updateStatus = useUpdateTaskStatus();
  const { addEntry } = useActivityFeed();
  useRoadmapSubscription();
  const boardStatus = combineStatus(queries);
  const pageEnter = usePageEnter(boardStatus !== "loading");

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
          onRetry={() => Promise.all(queries.map((q) => q.refetch()))}
          loading={<BoardSkeleton columns={COLUMNS.length} />}
        >
          <Board data-testid="task-board" enterIndex={1} onDragEnd={handleDragEnd}>
            {COLUMNS.map((c) => (
              <BoardColumn
                key={c.status}
                id={c.status}
                title={c.label}
                count={columns[c.status].total}
                emptyTitle="No tasks"
                more={columns[c.status].more}
              >
                {columns[c.status].items.map((task) => (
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
