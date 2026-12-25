import { useState } from "react";
import { CircleCheck } from "lucide-react";
import { useBoardCardExpanded } from "@/hooks/useBoardState";
import { useStories } from "@/hooks/useStories";
import type { EpicResponse } from "@/lib/types";
import { BoardCard, BoardCardExpandButton, BoardCardTitle } from "@/components/ui/Board";
import { CardHeader, CardContent } from "@/components/ui/card";
import { ListState, listStatus } from "@/components/ui/ListState";
import { MetaLine } from "@/components/ui/MetaLine";
import { Skeleton } from "@/components/ui/skeleton";
import ReadinessBadge from "@/components/roadmap/ReadinessBadge";
import PriorityBadge from "@/components/roadmap/PriorityBadge";
import { priorityMeta } from "@/lib/priorityMeta";
import { roadmapLevelMeta } from "@/lib/roadmapLevel";
import TruncatedText from "@/components/ui/TruncatedText";
import { cn } from "@/lib/utils";

const levelMeta = roadmapLevelMeta("epic");

interface Props {
  epic: EpicResponse;
  /** Whether this card is the currently-focused Epic — drives highlight styling. */
  isFocused?: boolean;
  /** Called on card click (excluding the expand chevron, which already stops propagation). */
  onFocus?: (epicId: string) => void;
  /**
   * Whether this card should render pre-expanded on mount, with no click needed — used when the
   * card arrives already focused on one of its Stories (a `story` focus param). Only read at mount
   * (`useBoardCardExpanded`), which records it as the card's choice; changing it after mount does
   * not re-expand/re-collapse an already-mounted card — the same "click-only, never auto-cleared"
   * semantics focus has generally.
   */
  initiallyExpanded?: boolean;
  /** The Story (if any) to highlight once the Story list is visible. */
  focusedStoryId?: string;
  /**
   * Receives the card's DOM node so the page can `scrollIntoView` it. Not a plain `ref` prop:
   * `BoardCard` merges it with dnd-kit's own node ref, so neither clobbers the other.
   */
  cardRef?: (node: HTMLDivElement | null) => void;
}

/**
 * A single Roadmap Board card. Draggable via dnd-kit (`useDraggable`); the
 * page resolves the drop in its `onDragEnd`, through `Board`. Expanding lazily
 * fetches the Epic's Stories — `hasLoadedStories` stays true once tripped so
 * collapsing/re-expanding reuses the cached `useStories` query instead of
 * re-fetching (only the *visibility* of the story list toggles on `expanded`).
 * Inside a `Board`, `expanded` lives on the board, so it survives a lane change.
 */
export default function EpicBoardCard({
  epic,
  isFocused = false,
  onFocus,
  initiallyExpanded = false,
  focusedStoryId,
  cardRef,
}: Props) {
  const [expanded, setExpanded] = useBoardCardExpanded(epic.id, initiallyExpanded);
  const [hasLoadedStories, setHasLoadedStories] = useState(expanded);

  // The board holds `expanded`, so it can turn true without this card's toggle; an open list must
  // never sit on a disabled query, which renders as an empty list that never fetches.
  const storiesQuery = useStories(
    hasLoadedStories || expanded ? epic.id : undefined
  );
  const stories = storiesQuery.data;

  function toggleExpand() {
    setExpanded(!expanded);
    if (!hasLoadedStories) setHasLoadedStories(true);
  }

  return (
    <BoardCard
      dragId={epic.id}
      dragData={{ stage: epic.stage }}
      nodeRef={cardRef}
      data-testid="epic-board-card"
      data-epic-id={epic.id}
      data-focused={isFocused ? "true" : "false"}
      onClick={() => onFocus?.(epic.id)}
      className={cn(isFocused && "ring-2 ring-ring ring-offset-2 ring-offset-card")}
    >
      <CardHeader className="gap-1 p-3 pb-2">
        <div className="flex items-start justify-between gap-2">
          <BoardCardTitle
            to={`/roadmap/epics/${epic.id}`}
            icon={levelMeta.Icon}
            iconClassName={levelMeta.textClass}
            data-testid="epic-board-card-title"
          >
            {epic.title}
          </BoardCardTitle>
          <BoardCardExpandButton
            expanded={expanded}
            onToggle={toggleExpand}
            noun="stories"
            data-testid="epic-board-card-expand"
          />
        </div>
        <MetaLine data-testid="epic-board-card-meta">
          {priorityMeta(epic.priority) && (
            <PriorityBadge priority={epic.priority} size="compact" data-testid="epic-board-card-priority" />
          )}
          <span data-testid="epic-board-card-progress">
            {epic.progress.doneTasks} of {epic.progress.totalTasks} tasks complete
          </span>
          {epic.readyItemCount > 0 && (
            <span data-testid="epic-board-card-ready-count" className="inline-flex items-center gap-1">
              <CircleCheck aria-hidden className="size-3" />
              {epic.readyItemCount} ready
            </span>
          )}
        </MetaLine>
      </CardHeader>

      {expanded && (
        <CardContent data-testid="epic-board-card-stories" className="p-3 pt-0">
          <ListState
            status={listStatus(storiesQuery, stories?.length === 0)}
            loading={<Skeleton className="h-4 w-full" />}
            error="Failed to load stories."
            errorTestId="epic-board-card-stories-error"
            onRetry={() => storiesQuery.refetch()}
            empty={{ variant: "inline", title: "No stories yet.", className: "text-xs" }}
          >
            <ul className="flex flex-col gap-0.5">
              {stories?.map((story) => (
                <li
                  key={story.id}
                  data-testid="epic-board-card-story"
                  data-story-id={story.id}
                  data-focused={story.id === focusedStoryId ? "true" : "false"}
                  className={cn(
                    "flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs",
                    story.id === focusedStoryId && "ring-2 ring-ring",
                  )}
                >
                  <TruncatedText className="min-w-0 flex-1">{story.title}</TruncatedText>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <ReadinessBadge
                      readiness={story.readiness}
                      size="compact"
                      data-testid="epic-board-card-story-blocked"
                    />
                    <span
                      data-testid="epic-board-card-story-progress"
                      className="text-muted-foreground"
                    >
                      {story.progress.doneTasks}/{story.progress.totalTasks}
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
