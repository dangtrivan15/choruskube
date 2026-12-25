import type { TaskResponse } from "@/lib/types";
import { BoardCard, BoardCardTitle } from "@/components/ui/Board";
import { CardHeader } from "@/components/ui/card";
import RunStatusBadge from "@/components/runs/RunStatusBadge";
import PriorityBadge from "@/components/roadmap/PriorityBadge";
import { MetaLine } from "@/components/ui/MetaLine";
import { priorityMeta } from "@/lib/priorityMeta";
import { storyRunFact } from "@/lib/storyRuns";
import { roadmapLevelMeta } from "@/lib/roadmapLevel";

const levelMeta = roadmapLevelMeta("task");

interface Props {
  task: TaskResponse;
}

/**
 * A single Task Board card. Draggable via dnd-kit (`useDraggable`); the page
 * resolves the drop in its `onDragEnd`, through `Board`. Unlike EpicBoardCard, a Task
 * has no nested children to expand — it's the leaf of the roadmap hierarchy —
 * so this is a flat, non-expandable summary showing the title, then one meta line
 * of priority, its most recent run's status and its story-run state. It never says its own
 * status: a Task card always sits in the column of that status.
 *
 * Deliberately does not render a readiness badge: the listing endpoint's
 * shared mapper hardcodes `TaskResponse.readiness` to `null`, so a badge here
 * could never show a value. (Story/Task rows elsewhere in the app do show
 * readiness badges from a different, unrelated code path.)
 */
export default function TaskBoardCard({ task }: Props) {
  return (
    <BoardCard
      dragId={task.id}
      dragData={{ status: task.status }}
      dragDisabled={task.storyRun != null}
      data-testid="task-board-card"
      data-task-id={task.id}
    >
      <CardHeader className="gap-1 p-3 pb-2">
        <BoardCardTitle
          to={`/tasks/${task.id}`}
          icon={levelMeta.Icon}
          iconClassName={levelMeta.textClass}
          data-testid="task-board-card-title"
        >
          {task.title}
        </BoardCardTitle>
        <div data-testid="task-board-card-status">
          <MetaLine>
            {priorityMeta(task.priority) && (
              <PriorityBadge priority={task.priority} size="compact" data-testid="task-board-card-priority-badge" />
            )}
            {task.latestRunStatus && (
              <span data-testid="task-board-card-run-status">
                <RunStatusBadge status={task.latestRunStatus} />
              </span>
            )}
            {task.storyRun && <span data-testid="task-run-state">{storyRunFact(task.storyRun)}</span>}
          </MetaLine>
        </div>
      </CardHeader>
    </BoardCard>
  );
}
