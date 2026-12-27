import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import type { DragEndEvent } from "@dnd-kit/core";
import { useEpic, useUpdateEpicStage } from "@/hooks/useEpics";
import { boardStatus as combineStatus, useBoardColumn, type BoardColumnState } from "@/hooks/useBoardColumn";
import { usePageEnter } from "@/hooks/usePageEnter";
import { scrollBehavior } from "@/lib/motion";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import { useActivityFeed } from "@/hooks/useActivityFeed";
import { showMutationToast } from "@/lib/toast-messages";
import { BOARD_LANES, type BoardLane, DONE_DROP_REFUSED, boardDrop, boardLane } from "@/lib/boardLanes";
import { parseFocusParams, focusToSearchParamsInit } from "@/lib/roadmapFocus";
import { ListState } from "@/components/ui/ListState";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import EpicBoardCard from "@/components/roadmap/EpicBoardCard";
import RoadmapReadyToggle from "@/components/roadmap/RoadmapReadyToggle";
import RoadmapViewControls from "@/components/roadmap/RoadmapViewControls";
import { Board, BoardColumn, BoardSkeleton } from "@/components/ui/Board";
import type { EpicResponse } from "@/lib/types";

/**
 * Roadmap Board — a Kanban view of Epics, one column per lane, each loading its own pages. An
 * Epic whose Tasks are all done shows in Done whatever its stage, until someone rolls it out
 * (the server decides which lane an Epic is in). Dragging a card to a new column PATCHes the stage
 * (see useUpdateEpicStage) as `boardDrop` allows.
 */
export default function RoadmapBoardPage() {
  const [readyOnly, setReadyOnly] = useState(false);
  const filters: Record<string, string> = readyOnly ? { readiness: "READY" } : {};
  const columns: Record<BoardLane, BoardColumnState<EpicResponse>> = {
    backlog: useBoardColumn<EpicResponse>("epics", "backlog", filters),
    in_progress: useBoardColumn<EpicResponse>("epics", "in_progress", filters),
    done: useBoardColumn<EpicResponse>("epics", "done", filters),
    rolled_out: useBoardColumn<EpicResponse>("epics", "rolled_out", filters),
  };
  const queries = BOARD_LANES.map((c) => columns[c.lane].query);
  const updateStage = useUpdateEpicStage();
  const { addEntry } = useActivityFeed();
  const [searchParams, setSearchParams] = useSearchParams();
  useRoadmapSubscription();
  const boardStatus = combineStatus(queries);
  const pageEnter = usePageEnter(boardStatus !== "loading");

  const rawFocus = parseFocusParams(searchParams);
  const loadedFocus = BOARD_LANES.some((c) => columns[c.lane].items.some((e) => e.id === rawFocus.epicId));
  // A deep link can name an Epic past the first page of its column. It is fetched on its own and
  // shown at the top of its column until that column's own page loads it. A failed fetch (deleted,
  // garbage, or an id from a different org — the Negative/security case) leaves nothing focused.
  const fetched = useEpic(loadedFocus || boardStatus !== "ready" ? undefined : rawFocus.epicId).data;
  const linked = fetched?.id === rawFocus.epicId ? fetched : undefined;
  const linkedLane =
    linked && (!readyOnly || linked.readyItemCount > 0) ? boardLane(linked.stage, linked.progress) : undefined;
  const lane = (l: BoardLane) =>
    linked && linkedLane === l ? [linked, ...columns[l].items] : columns[l].items;
  const epics = BOARD_LANES.flatMap((c) => lane(c.lane));

  // Nothing focused covers every unknown `epic` id, all the way out to the switcher — not just "no
  // card highlighted". A `story` id is left for EpicBoardCard to resolve once its own
  // (lazily-fetched) Stories are in: Board never loads every card's Stories up front.
  const focusedEpicId = loadedFocus || linkedLane ? rawFocus.epicId : undefined;
  const focusedStoryId = focusedEpicId ? rawFocus.storyId : undefined;

  const cardNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const registerCardRef = useCallback(
    (epicId: string) => (node: HTMLDivElement | null) => {
      if (node) {
        cardNodesRef.current.set(epicId, node);
      } else {
        cardNodesRef.current.delete(epicId);
      }
    },
    []
  );

  const handleFocusEpic = useCallback(
    (epicId: string) => {
      // history replace, not push — ordinary card browsing shouldn't balloon the
      // back-button history the way a `push` on every click would.
      setSearchParams(focusToSearchParamsInit({ epicId }), { replace: true });
    },
    [setSearchParams]
  );

  // Scrolls when the focus changes or its card first appears (on first mount its ref exists only
  // once the Epics have rendered), never on a later render: "Show more" must not pull the board back.
  const focusedCardShown = epics.some((e) => e.id === focusedEpicId);
  useEffect(() => {
    if (!focusedEpicId || !focusedCardShown) return;
    cardNodesRef.current.get(focusedEpicId)?.scrollIntoView?.({ behavior: scrollBehavior(), block: "nearest" });
  }, [focusedEpicId, focusedCardShown]);

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over) return;
    const from = BOARD_LANES.find((c) => lane(c.lane).some((e) => e.id === String(active.id)));
    const epic = epics.find((e) => e.id === String(active.id));
    if (!from || !epic) return;

    const drop = boardDrop(from.lane, String(over.id));
    if (drop.kind === "refuse") {
      addEntry(showMutationToast(DONE_DROP_REFUSED, "info"));
    } else if (drop.kind === "move") {
      updateStage.mutate({ id: epic.id, stage: drop.stage });
    }
  }

  return (
    <PageShell fill {...pageEnter}>
      <PageHeader
        title="Roadmap"
        data-testid="roadmap-board-heading"
        enterIndex={0}
        toolbar={<RoadmapReadyToggle checked={readyOnly} onChange={setReadyOnly} />}
      >
        <RoadmapViewControls
          level="epic"
          view="board"
          focusedEpicId={focusedEpicId}
          focusedStoryId={focusedStoryId}
        />
      </PageHeader>

      <div className="mt-4 flex min-h-0 flex-1 flex-col">
        <ListState
          status={boardStatus}
          error="Failed to load the board."
          onRetry={() => Promise.all(queries.map((q) => q.refetch()))}
          loading={<BoardSkeleton columns={BOARD_LANES.length} />}
        >
          <Board data-testid="roadmap-board" enterIndex={1} onDragEnd={handleDragEnd}>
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
                emptyTitle={readyOnly ? "Nothing ready in this stage" : "No epics"}
                more={column.more}
              >
                {lane(c.lane).map((epic) => {
                  const isFocused = epic.id === focusedEpicId;
                  return (
                    <EpicBoardCard
                      key={epic.id}
                      epic={epic}
                      isFocused={isFocused}
                      initiallyExpanded={isFocused && Boolean(focusedStoryId)}
                      focusedStoryId={focusedStoryId}
                      onFocus={handleFocusEpic}
                      cardRef={registerCardRef(epic.id)}
                    />
                  );
                })}
              </BoardColumn>
              );
            })}
          </Board>
        </ListState>
      </div>
    </PageShell>
  );
}
