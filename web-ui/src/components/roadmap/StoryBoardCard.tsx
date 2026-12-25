import { useState } from "react";
import { useBoardCardExpanded } from "@/hooks/useBoardState";
import { useTasks } from "@/hooks/useTasks";
import type { StoryResponse } from "@/lib/types";
import { BoardCard, BoardCardExpandButton, BoardCardTitle } from "@/components/ui/Board";
import { CardHeader, CardContent } from "@/components/ui/card";
import { ListState, listStatus } from "@/components/ui/ListState";
import { MetaLine } from "@/components/ui/MetaLine";
import { Skeleton } from "@/components/ui/skeleton";
import ReadinessBadge from "@/components/roadmap/ReadinessBadge";
import PriorityBadge from "@/components/roadmap/PriorityBadge";
import { priorityMeta } from "@/lib/priorityMeta";
import { roadmapLevelMeta } from "@/lib/roadmapLevel";
import { storyRunNote } from "@/lib/storyRuns";
import TruncatedText from "@/components/ui/TruncatedText";

const levelMeta = roadmapLevelMeta("story");

interface Props {
  story: StoryResponse;
}

/**
 * A single Story Board card. Draggable via dnd-kit (`useDraggable`); the
 * page resolves the drop in its `onDragEnd`, through `Board`. Expanding lazily
 * fetches the Story's Tasks — mirrors EpicBoardCard's expand pattern one
 * level down the hierarchy: `hasLoadedTasks` stays true once tripped so
 * collapsing/re-expanding reuses the cached `useTasks` query instead of
 * re-fetching (only the *visibility* of the task list toggles on `expanded`).
 * Inside a `Board`, `expanded` lives on the board, so it survives a lane change.
 */
export default function StoryBoardCard({ story }: Props) {
  const [expanded, setExpanded] = useBoardCardExpanded(story.id);
  const [hasLoadedTasks, setHasLoadedTasks] = useState(expanded);

  // The board holds `expanded`, so it can turn true without this card's toggle; an open list must
  // never sit on a disabled query, which renders as an empty list that never fetches.
  const tasksQuery = useTasks(
    hasLoadedTasks || expanded ? story.id : undefined
  );
  const tasks = tasksQuery.data;

  function toggleExpand() {
    setExpanded(!expanded);
    if (!hasLoadedTasks) setHasLoadedTasks(true);
  }

  return (
    <BoardCard
      dragId={story.id}
      dragData={{ stage: story.stage }}
      data-testid="story-board-card"
      data-story-id={story.id}
    >
      <CardHeader className="gap-1 p-3 pb-2">
        <div className="flex items-start justify-between gap-2">
          <BoardCardTitle
            to={`/roadmap/epics/${story.epicId}/stories/${story.id}`}
            icon={levelMeta.Icon}
            iconClassName={levelMeta.textClass}
            data-testid="story-board-card-title"
          >
            {story.title}
          </BoardCardTitle>
          <BoardCardExpandButton
            expanded={expanded}
            onToggle={toggleExpand}
            noun="tasks"
            data-testid="story-board-card-expand"
          />
        </div>
        <MetaLine data-testid="story-board-card-meta">
          {priorityMeta(story.priority) && (
            <PriorityBadge priority={story.priority} size="compact" data-testid="story-board-card-priority" />
          )}
          <span data-testid="story-board-card-progress">
            {story.progress.doneTasks} of {story.progress.totalTasks} tasks complete
          </span>
        </MetaLine>
      </CardHeader>

      {expanded && (
        <CardContent data-testid="story-board-card-tasks" className="p-3 pt-0">
          <ListState
            status={listStatus(tasksQuery, tasks?.length === 0)}
            loading={<Skeleton className="h-4 w-full" />}
            error="Failed to load tasks."
            errorTestId="story-board-card-tasks-error"
            onRetry={() => tasksQuery.refetch()}
            empty={{ variant: "inline", title: "No tasks yet.", className: "text-xs" }}
          >
            <ul className="flex flex-col gap-0.5">
              {tasks?.map((task) => (
                <li
                  key={task.id}
                  data-testid="story-board-card-task"
                  className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md px-2 py-1 text-xs"
                >
                  {/* The facts wrap under the title, never squeeze it: a run note is wider than a phone column's row. */}
                  <TruncatedText className="min-w-0 flex-1 basis-24">{task.title}</TruncatedText>{" "}
                  <div className="ml-auto flex min-w-0 items-center gap-1.5">
                    <ReadinessBadge
                      readiness={task.readiness}
                      size="compact"
                      data-testid="story-board-card-task-blocked"
                    />
                    {task.readiness === "BLOCKED" && " "}
                    <span className="text-muted-foreground">
                      <span data-testid="story-board-card-task-status">{task.status.replace(/_/g, " ")}</span>
                      {task.storyRun && (
                        <>
                          {" "}
                          <span data-testid="story-board-card-task-run-state">{storyRunNote(task.storyRun)}</span>
                        </>
                      )}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </ListState>
        </CardContent>
      )}
    </BoardCard>
  );
}
