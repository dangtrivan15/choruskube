import { useMemo, useState } from "react";
import { useParams } from "react-router";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BackLink } from "@/components/ui/BackLink";
import { useRoadmapGraph } from "@/hooks/useRoadmapGraph";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import { useMobileBreakpoint } from "@/hooks/useMobileBreakpoint";
import RoadmapGraph, { findDetailItem } from "@/components/roadmap/RoadmapGraph";
import RoadmapGraphDetailPanel, {
  type RoadmapDetailItem,
  type BlockableItemRef,
} from "@/components/roadmap/RoadmapGraphDetailPanel";
import RoadmapViewControls from "@/components/roadmap/RoadmapViewControls";
import { clampFocusToStory } from "@/lib/roadmapFocus";
import BottomSheet from "@/components/ui/BottomSheet";
import { Skeleton } from "@/components/ui/skeleton";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import type { RoadmapGraphSnapshot } from "@/lib/types";

/**
 * Every item in this Epic's graph a Story/Task can pick as a blocker — its
 * own Stories/Tasks, plus the Epic itself (Epic-tier dependencies): the
 * backend treats the Epic as a candidate in its own right for an edge whose
 * other endpoint is inside its own tree (`EpicReadinessAssembler.loadEpicCandidates`
 * adds `epicId` to `candidateIds`), so the picker must offer it too.
 */
function buildBlockableItems(snapshot: RoadmapGraphSnapshot): BlockableItemRef[] {
  return [
    { id: snapshot.epic.id, itemType: "epic", title: snapshot.epic.title },
    ...snapshot.stories.map((s): BlockableItemRef => ({ id: s.id, itemType: "story", title: s.title })),
    ...snapshot.tasks.map((t): BlockableItemRef => ({ id: t.id, itemType: "task", title: t.title })),
  ];
}

/**
 * Roadmap Graph View for a single Epic — the Epic's Story/Task tree plus
 * blocking dependency edges, rendered with RoadmapGraph and a click-to-open
 * detail sidebar. Mirrors RunMonitorPage's fetch + STOMP-subscribe + graph +
 * detail-panel composition.
 */
export default function RoadmapGraphPage() {
  const { epicId } = useParams<{ epicId: string }>();
  const { data: snapshot, isLoading } = useRoadmapGraph(epicId);
  // Store only the selected node's id, not the detail object itself: `snapshot` is refetched
  // whenever useRoadmapSubscription invalidates the `["epics"]` query (any roadmap-items STOMP
  // event), but a snapshotted RoadmapDetailItem object would keep rendering its title/status/etc.
  // from the moment it was clicked. Re-resolving from the latest `snapshot` on every render keeps
  // the open detail panel in sync with the same live data the graph nodes already reflect, and
  // gracefully closes the panel if the selected item is ever removed from the fresh snapshot.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const isMobile = useMobileBreakpoint();
  useRoadmapSubscription();

  const blockableItems = useMemo(() => (snapshot ? buildBlockableItems(snapshot) : []), [snapshot]);
  const selected = useMemo<RoadmapDetailItem | null>(
    () => (selectedId && snapshot ? findDetailItem(selectedId, snapshot) : null),
    [selectedId, snapshot],
  );
  // Outgoing focus for the view switcher: this Epic (from the route), plus whatever's
  // selected in the detail panel clamped down to its Story — `selected` is passed
  // straight through since `clampFocusToStory` already tolerates `null` (nothing selected).
  const outgoingFocus = useMemo(() => clampFocusToStory(selected), [selected]);

  if (isLoading) {
    return (
      <PageShell>
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-[500px] w-full" />
      </PageShell>
    );
  }

  if (!snapshot) {
    return (
      <PageShell>
        <div data-testid="roadmap-graph-not-found" className="text-muted-foreground">
          Epic not found
        </div>
      </PageShell>
    );
  }

  return (
    <PageShell fill>
      <PageHeader title={`${snapshot.epic.title} — Graph`} data-testid="roadmap-graph-heading">
        <RoadmapViewControls
          level="epic"
          view="graph"
          focusedEpicId={snapshot.epic.id}
          focusedStoryId={outgoingFocus.storyId}
        />
        <BackLink to={`/roadmap/epics/${snapshot.epic.id}`}>Back to Epic</BackLink>
      </PageHeader>

      <div className="relative flex flex-1 overflow-hidden">
        <div className="flex-1">
          <RoadmapGraph snapshot={snapshot} onNodeSelect={(detail) => setSelectedId(detail?.item.id ?? null)} />
        </div>

        {!isMobile && selected && (
          <div className="w-[360px] shrink-0 overflow-y-auto overflow-x-hidden border-l">
            <div className="flex justify-end px-2 py-1 border-b">
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={() => setSelectedId(null)}
                data-testid="roadmap-graph-detail-close"
                aria-label="Close detail panel"
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="size-4" />
              </Button>
            </div>
            <RoadmapGraphDetailPanel
              detail={selected}
              epicId={snapshot.epic.id}
              dependencies={snapshot.dependencies}
              blockableItems={blockableItems}
              externalBlockers={snapshot.externalBlockers}
            />
          </div>
        )}
      </div>

      {isMobile && (
        <BottomSheet
          open={!!selected}
          onOpenChange={(open) => {
            if (!open) setSelectedId(null);
          }}
          title={selected?.item.title ?? "Detail"}
          hideTitle
          data-testid="roadmap-graph-mobile-detail-overlay"
        >
          {selected && (
            <RoadmapGraphDetailPanel
              detail={selected}
              epicId={snapshot.epic.id}
              dependencies={snapshot.dependencies}
              blockableItems={blockableItems}
              externalBlockers={snapshot.externalBlockers}
            />
          )}
        </BottomSheet>
      )}
    </PageShell>
  );
}
