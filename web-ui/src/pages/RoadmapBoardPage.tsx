import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import {
  DndContext,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { useEpics, useUpdateEpicStage, EPIC_BOARD_PAGINATION } from "@/hooks/useEpics";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import { useActivityFeed } from "@/hooks/useActivityFeed";
import { showMutationToast } from "@/lib/toast-messages";
import { BOARD_LANES, DONE_DROP_REFUSED, boardDrop, boardLane, groupByLane } from "@/lib/boardLanes";
import { parseFocusParams, focusToSearchParamsInit } from "@/lib/roadmapFocus";
import { ListState, listStatus } from "@/components/ui/ListState";
import { Skeleton } from "@/components/ui/skeleton";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import EpicBoardCard from "@/components/roadmap/EpicBoardCard";
import RoadmapReadyToggle from "@/components/roadmap/RoadmapReadyToggle";
import RoadmapViewControls from "@/components/roadmap/RoadmapViewControls";
import { BoardColumn } from "@/components/ui/Board";
import { Separator } from "@/components/ui/separator";

/**
 * Roadmap Board — a Kanban view of Epics grouped into columns by `stage`. An
 * Epic whose Tasks are all done shows in Done whatever its stage, until someone
 * rolls it out (see `boardLane`). Dragging a card to a new column PATCHes the
 * stage (see useUpdateEpicStage) as `boardDrop` allows.
 */
export default function RoadmapBoardPage() {
  const [readyOnly, setReadyOnly] = useState(false);
  const boardQuery = useEpics(undefined, EPIC_BOARD_PAGINATION, readyOnly);
  const { data: pageData, refetch } = boardQuery;
  const updateStage = useUpdateEpicStage(readyOnly);
  const { addEntry } = useActivityFeed();
  const [searchParams, setSearchParams] = useSearchParams();
  useRoadmapSubscription();

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor)
  );

  const epics = pageData?.content;

  const rawFocus = parseFocusParams(searchParams);
  // An `epic` id that doesn't match any loaded Epic (deleted, garbage, or an id from a different
  // org — the Negative/security case) is treated as "nothing focused", all the way out to the
  // switcher — not just "no card highlighted". A `story` id is left for EpicBoardCard to resolve
  // once its own (lazily-fetched) Stories are in: Board never loads every card's Stories up front,
  // so it has nothing to validate a `story` id against without that pass otherwise-eager fetch.
  const focusedEpicId = epics?.some((e) => e.id === rawFocus.epicId) ? rawFocus.epicId : undefined;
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

  useEffect(() => {
    if (!focusedEpicId) return;
    const node = cardNodesRef.current.get(focusedEpicId);
    node?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    // Re-run once the Epics list (re)loads too, not just when focusedEpicId itself changes — on
    // first mount with a focus already in the URL, the focused card's ref only exists once `epics`
    // has actually rendered it.
  }, [focusedEpicId, epics]);

  const byLane = useMemo(() => groupByLane(epics ?? [], "Roadmap Board", "epic"), [epics]);

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over) return;
    const epic = epics?.find((e) => e.id === String(active.id));
    if (!epic) return;

    const drop = boardDrop(boardLane(epic.stage, epic.progress), String(over.id));
    if (drop.kind === "refuse") {
      addEntry(showMutationToast(DONE_DROP_REFUSED, "info"));
    } else if (drop.kind === "move") {
      updateStage.mutate({ id: epic.id, stage: drop.stage });
    }
  }

  return (
    <PageShell fill>
      <PageHeader title="Roadmap Board" data-testid="roadmap-board-heading">
        <RoadmapViewControls
          level="epic"
          view="board"
          focusedEpicId={focusedEpicId}
          focusedStoryId={focusedStoryId}
        />
        <Separator orientation="vertical" className="h-6 w-px" />
        <RoadmapReadyToggle checked={readyOnly} onChange={setReadyOnly} />
      </PageHeader>

      <ListState
        status={listStatus(boardQuery, false)}
        error="Failed to load the board."
        onRetry={() => refetch()}
        loading={
          <div className="mt-4 flex flex-1 gap-4">
            {BOARD_LANES.map((c) => (
              <Skeleton key={c.lane} className="h-full flex-1" />
            ))}
          </div>
        }
      >
        <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
          <div data-testid="roadmap-board" className="mt-4 flex flex-1 gap-4 overflow-x-auto">
            {BOARD_LANES.map((c) => (
              <BoardColumn
                key={c.lane}
                id={c.lane}
                title={c.label}
                count={byLane[c.lane].length}
                caption={c.caption}
                disabled={!c.takesDrops}
                emptyTitle={readyOnly ? "Nothing ready in this stage" : "No epics"}
              >
                {byLane[c.lane].map((epic) => {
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
            ))}
          </div>
        </DndContext>
      </ListState>
    </PageShell>
  );
}
