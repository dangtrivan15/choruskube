import type { DragEndEvent } from "@dnd-kit/core";
import { useUpdateStoryStage } from "@/hooks/useStories";
import { boardStatus as combineStatus, useBoardColumn, type BoardColumnState } from "@/hooks/useBoardColumn";
import { usePageEnter } from "@/hooks/usePageEnter";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import { useActivityFeed } from "@/hooks/useActivityFeed";
import { showMutationToast } from "@/lib/toast-messages";
import { BOARD_LANES, type BoardLane, DONE_DROP_REFUSED, boardDrop } from "@/lib/boardLanes";
import type { StoryResponse } from "@/lib/types";
import { ListState } from "@/components/ui/ListState";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import StoryBoardCard from "@/components/roadmap/StoryBoardCard";
import { Board, BoardColumn, BoardSkeleton } from "@/components/ui/Board";
import RoadmapViewControls from "@/components/roadmap/RoadmapViewControls";

/**
 * Story Board — a Kanban view of Stories, one column per lane, each loading its own pages.
 * Story has its own persisted board `stage`, mirroring the Epic board
 * exactly — unlike the Task board (which maps its columns directly onto
 * `TaskResponse.status`). A Story whose Tasks are all done shows in Done
 * whatever its stage, until someone rolls it out (the server decides the lane).
 * Dragging a card to a new column PATCHes the stage (see
 * useUpdateStoryStage) as `boardDrop` allows.
 */
export default function StoryBoardPage() {
  const columns: Record<BoardLane, BoardColumnState<StoryResponse>> = {
    backlog: useBoardColumn<StoryResponse>("stories", "backlog"),
    in_progress: useBoardColumn<StoryResponse>("stories", "in_progress"),
    done: useBoardColumn<StoryResponse>("stories", "done"),
    rolled_out: useBoardColumn<StoryResponse>("stories", "rolled_out"),
  };
  const queries = BOARD_LANES.map((c) => columns[c.lane].query);
  const updateStage = useUpdateStoryStage();
  const { addEntry } = useActivityFeed();
  useRoadmapSubscription();
  const boardStatus = combineStatus(queries);
  const pageEnter = usePageEnter(boardStatus !== "loading");


  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over) return;
    const from = BOARD_LANES.find((c) => columns[c.lane].items.some((s) => s.id === String(active.id)));
    if (!from) return;
    const story = columns[from.lane].items.find((s) => s.id === String(active.id));
    if (!story) return;

    const drop = boardDrop(from.lane, String(over.id));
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
          onRetry={() => Promise.all(queries.map((q) => q.refetch()))}
          loading={<BoardSkeleton columns={BOARD_LANES.length} />}
        >
          <Board data-testid="story-board" enterIndex={1} onDragEnd={handleDragEnd}>
            {BOARD_LANES.map((c) => {
              const column = columns[c.lane];
              return (
                <BoardColumn
                  key={c.lane}
                  id={c.lane}
                  title={c.label}
                  count={column.total}
                  caption={c.caption}
                  disabled={!c.takesDrops}
                  emptyTitle="No stories"
                  more={column.more}
                >
                  {column.items.map((story) => (
                    <StoryBoardCard key={story.id} story={story} />
                  ))}
                </BoardColumn>
              );
            })}
          </Board>
        </ListState>
      </div>
    </PageShell>
  );
}
