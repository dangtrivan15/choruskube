import { useMemo } from "react";
import type { DragEndEvent } from "@dnd-kit/core";
import { useAllStories, useUpdateStoryStage, STORY_BOARD_PAGINATION } from "@/hooks/useStories";
import { usePageEnter } from "@/hooks/usePageEnter";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import { useActivityFeed } from "@/hooks/useActivityFeed";
import { showMutationToast } from "@/lib/toast-messages";
import { BOARD_LANES, DONE_DROP_REFUSED, boardDrop, boardLane, groupByLane } from "@/lib/boardLanes";
import { ListState, listStatus } from "@/components/ui/ListState";
import { Skeleton } from "@/components/ui/skeleton";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import StoryBoardCard from "@/components/roadmap/StoryBoardCard";
import { Board, BoardColumn } from "@/components/ui/Board";
import RoadmapViewControls from "@/components/roadmap/RoadmapViewControls";

/**
 * Story Board — a Kanban view of Stories grouped into columns by `stage`.
 * Story has its own persisted board `stage`, mirroring the Epic board
 * exactly — unlike the Task board (which maps its columns directly onto
 * `TaskResponse.status`). A Story whose Tasks are all done shows in Done
 * whatever its stage, until someone rolls it out (see `boardLane`).
 * Dragging a card to a new column PATCHes the stage (see
 * useUpdateStoryStage) as `boardDrop` allows.
 */
export default function StoryBoardPage() {
  const boardQuery = useAllStories(undefined, STORY_BOARD_PAGINATION);
  const { data: pageData, refetch } = boardQuery;
  const updateStage = useUpdateStoryStage();
  const { addEntry } = useActivityFeed();
  useRoadmapSubscription();
  const boardStatus = listStatus(boardQuery, false);
  const pageEnter = usePageEnter(boardStatus !== "loading");

  const stories = pageData?.content;
  const byLane = useMemo(() => groupByLane(stories ?? [], "Story Board", "story"), [stories]);

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over) return;
    const story = stories?.find((s) => s.id === String(active.id));
    if (!story) return;

    const drop = boardDrop(boardLane(story.stage, story.progress), String(over.id));
    if (drop.kind === "refuse") {
      addEntry(showMutationToast(DONE_DROP_REFUSED, "info"));
    } else if (drop.kind === "move") {
      updateStage.mutate({ id: story.id, stage: drop.stage });
    }
  }

  return (
    <PageShell fill {...pageEnter}>
      <PageHeader title="Roadmap" data-testid="story-board-heading" enterIndex={0}>
        <RoadmapViewControls level="story" view="board" />
      </PageHeader>

      <div className="mt-4 flex min-h-0 flex-1 flex-col">
        <ListState
          status={boardStatus}
          error="Failed to load the board."
          onRetry={() => refetch()}
          loading={
            <div className="flex min-h-0 flex-1 gap-4">
              {BOARD_LANES.map((c) => (
                <Skeleton key={c.lane} className="h-full flex-1" />
              ))}
            </div>
          }
        >
          <Board data-testid="story-board" enterIndex={1} onDragEnd={handleDragEnd}>
            {BOARD_LANES.map((c) => (
              <BoardColumn
                key={c.lane}
                id={c.lane}
                title={c.label}
                count={byLane[c.lane].length}
                caption={c.caption}
                disabled={!c.takesDrops}
                emptyTitle="No stories"
              >
                {byLane[c.lane].map((story) => (
                  <StoryBoardCard key={story.id} story={story} />
                ))}
              </BoardColumn>
            ))}
          </Board>
        </ListState>
      </div>
    </PageShell>
  );
}
