import { useState } from "react";
import { useBoardCardExpanded } from "@/hooks/useBoardState";
import { useTasks } from "@/hooks/useTasks";
import type { StoryResponse } from "@/lib/types";
import { BoardCard, BoardCardExpandButton, BoardCardTitle } from "@/components/ui/Board";
import { Card, CardHeader, CardContent } from "@/components/ui/card";
import EmptyState from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/skeleton";
import ReadinessBadge from "@/components/roadmap/ReadinessBadge";
import PriorityBadge from "@/components/roadmap/PriorityBadge";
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
  const { data: tasks, isLoading: tasksLoading } = useTasks(
    hasLoadedTasks || expanded ? story.id : undefined
  );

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
        <div className="flex flex-wrap items-center gap-2">
          <PriorityBadge priority={story.priority} size="compact" data-testid="story-board-card-priority" />
          <span data-testid="story-board-card-progress" className="text-xs text-muted-foreground">
            {story.progress.doneTasks} of {story.progress.totalTasks} tasks complete
          </span>
        </div>
      </CardHeader>

      {expanded && (
        <CardContent
          data-testid="story-board-card-tasks"
          className="flex flex-col gap-1.5 p-3 pt-0"
        >
          {tasksLoading && <Skeleton className="h-4 w-full" />}
          {tasks?.map((task) => (
            <Card
              key={task.id}
              data-testid="story-board-card-task"
              className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs"
            >
              <TruncatedText className="min-w-0 flex-1">{task.title}</TruncatedText>
              <div className="flex shrink-0 items-center gap-1.5">
                <ReadinessBadge
                  readiness={task.readiness}
                  size="compact"
                  data-testid="story-board-card-task-blocked"
                />
                <span data-testid="story-board-card-task-status" className="text-muted-foreground">
                  {task.status}
                </span>
                {task.storyRun && (
                  <span data-testid="story-board-card-task-run-state" className="text-muted-foreground">
                    {storyRunNote(task.storyRun)}
                  </span>
                )}
              </div>
            </Card>
          ))}
          {tasks && tasks.length === 0 && (
            <EmptyState variant="inline" className="text-xs" title="No tasks yet." />
          )}
        </CardContent>
      )}
    </BoardCard>
  );
}
