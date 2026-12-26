import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router";
import { useRoadmapGraph } from "@/hooks/useRoadmapGraph";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import { useMobileBreakpoint } from "@/hooks/useMobileBreakpoint";
import { useMediaQuery, DOCKED_PANEL_QUERY } from "@/hooks/useMediaQuery";
import { usePageEnter } from "@/hooks/usePageEnter";
import RoadmapGraph, { findDetailItem } from "@/components/roadmap/RoadmapGraph";
import RoadmapGraphDetailPanel, {
  type RoadmapDetailItem,
  type BlockableItemRef,
} from "@/components/roadmap/RoadmapGraphDetailPanel";
import RoadmapGraphLegend from "@/components/roadmap/RoadmapGraphLegend";
import RoadmapGraphPanelEmpty from "@/components/roadmap/RoadmapGraphPanelEmpty";
import RoadmapBreadcrumb from "@/components/roadmap/RoadmapBreadcrumb";
import RoadmapViewControls from "@/components/roadmap/RoadmapViewControls";
import { SidePanel } from "@/components/ui/SidePanel";
import { ListState } from "@/components/ui/ListState";
import { Skeleton } from "@/components/ui/skeleton";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import { ApiError } from "@/lib/api";
import { lastInputWasKeyboard } from "@/lib/inputModality";
import { enterStyle } from "@/lib/motion";
import { blockedRoots } from "@/lib/roadmapAttention";
import { clampFocusToStory } from "@/lib/roadmapFocus";
import type { RoadmapGraphSnapshot } from "@/lib/types";

/** The docked panel's width (SidePanel's default). */
const PANEL_WIDTH = 330;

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
 * blocking dependency edges, rendered with RoadmapGraph beside the run page's
 * floating item panel, which opens on what is blocked.
 */
export default function RoadmapGraphPage() {
  const { epicId } = useParams<{ epicId: string }>();
  // The route keeps this element mounted across Epics, so the key is what starts another Epic's
  // graph with its own collapse defaults and no carried selection.
  return <RoadmapGraphView key={epicId} epicId={epicId ?? ""} />;
}

function RoadmapGraphView({ epicId }: { epicId: string }) {
  const { data: snapshot, isLoading, isError, error, refetch } = useRoadmapGraph(epicId || undefined);
  useRoadmapSubscription();
  const isMobile = useMobileBreakpoint();
  const isDocked = useMediaQuery(DOCKED_PANEL_QUERY);
  const pageEnter = usePageEnter(!isLoading);

  // Store only the selected node's id, not the detail object itself: `snapshot` is refetched
  // whenever useRoadmapSubscription invalidates the `["epics"]` query (any roadmap-items STOMP
  // event), but a snapshotted RoadmapDetailItem object would keep rendering its title/status/etc.
  // from the moment it was clicked. Re-resolving from the latest `snapshot` on every render keeps
  // the open detail panel in sync with the same live data the graph nodes already reflect, and
  // gracefully closes the panel if the selected item is ever removed from the fresh snapshot.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Held in memory, not storage: a reload shows the panel again.
  const [panel, setPanel] = useState({ open: true, instant: false });
  const [swapInstant, setSwapInstant] = useState(pageEnter["data-page-enter"] === "instant");

  const workRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const focusPillRef = useRef(false);
  const focusTitleForRef = useRef<string | null>(null);

  const blockableItems = useMemo(() => (snapshot ? buildBlockableItems(snapshot) : []), [snapshot]);
  const selected = useMemo<RoadmapDetailItem | null>(
    () => (selectedId && snapshot ? findDetailItem(selectedId, snapshot) : null),
    [selectedId, snapshot],
  );
  // Outgoing focus for the view switcher: this Epic (from the route), plus whatever's
  // selected in the detail panel clamped down to its Story — `selected` is passed
  // straight through since `clampFocusToStory` already tolerates `null` (nothing selected).
  const outgoingFocus = useMemo(() => clampFocusToStory(selected), [selected]);
  const blocked = useMemo(() => (snapshot ? blockedRoots(snapshot) : []), [snapshot]);

  // Lags a render behind `isDocked`, so the render that crosses the breakpoint sees the change and
  // re-fits at once: only the panel opening or closing animates.
  const [seenDocked, setSeenDocked] = useState(isDocked);
  useEffect(() => setSeenDocked(isDocked), [isDocked]);
  const crossedBreakpoint = seenDocked !== isDocked;

  function select(id: string | null) {
    const keyboard = lastInputWasKeyboard();
    setSelectedId(id);
    setSwapInstant(keyboard);
    focusTitleForRef.current = keyboard && id ? id : null;
    if (id) setPanel({ open: true, instant: keyboard });
  }

  function closePanel() {
    const keyboard = lastInputWasKeyboard();
    focusPillRef.current = keyboard && isDocked;
    // The sheet's dismiss leaves the docked panel's own state alone, for a window made wider.
    setPanel((p) => ({ open: isDocked ? false : p.open, instant: keyboard }));
    setSelectedId(null);
  }

  function openPanel() {
    setPanel({ open: true, instant: lastInputWasKeyboard() });
  }

  // A keyboard close hands focus to the pill that reopens the panel.
  useEffect(() => {
    if (!panel.open && focusPillRef.current) {
      focusPillRef.current = false;
      pillRef.current?.focus();
    }
  }, [panel.open]);

  // The swap remounts the panel's content, so a keyboard pick lands focus on the new item's title.
  useEffect(() => {
    if (!isDocked || !selectedId || focusTitleForRef.current !== selectedId) return;
    focusTitleForRef.current = null;
    workRef.current?.querySelector<HTMLElement>('[data-testid="roadmap-detail-title"]')?.focus();
  }, [isDocked, selectedId]);

  function onWorkKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "Escape" || !isDocked || !selectedId || e.defaultPrevented) return;
    const target = e.target as HTMLElement;
    // A portaled dialog or menu bubbles its keydown here through React but is outside this DOM subtree.
    if (!e.currentTarget.contains(target)) return;
    if (target.closest("input, textarea, select, [contenteditable]")) return;
    const focusWasInPanel = !!target.closest('[data-testid="roadmap-graph-panel"]');
    select(null);
    if (focusWasInPanel) closeRef.current?.focus();
  }

  // A pick from the panel's list unmounts the row it came from, dropping focus to `body`, where no
  // work-area handler sees Escape.
  const bodyEscapeRef = useRef({ isDocked, selectedId, select });
  bodyEscapeRef.current = { isDocked, selectedId, select };
  useEffect(() => {
    function onDocumentKeyDown(e: KeyboardEvent) {
      const { isDocked, selectedId, select } = bodyEscapeRef.current;
      if (e.key !== "Escape" || e.target !== document.body) return;
      if (!isDocked || !selectedId || e.defaultPrevented) return;
      select(null);
    }
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => document.removeEventListener("keydown", onDocumentKeyDown);
  }, []);

  const trail = <RoadmapBreadcrumb variant="inline" root className="min-w-0" />;

  if (isLoading) {
    return (
      <PageShell fill {...pageEnter}>
        <Skeleton className="h-3 w-24" />
        <Skeleton className="mt-1.5 h-6 w-2/3" />
        <Skeleton className="mt-4 min-h-0 w-full flex-1" />
      </PageShell>
    );
  }

  if (!snapshot && isError && !(error instanceof ApiError && error.status === 404)) {
    return (
      <PageShell fill {...pageEnter}>
        <PageHeader title="Epic" breadcrumb={trail} />
        <ListState
          status="error"
          error="Failed to load this Epic's graph."
          errorTestId="roadmap-graph-load-error"
          onRetry={() => refetch()}
        />
      </PageShell>
    );
  }

  if (!snapshot) {
    return (
      <PageShell fill {...pageEnter}>
        <PageHeader title="Epic not found" data-testid="roadmap-graph-not-found" breadcrumb={trail} />
        <p className="text-sm text-muted-foreground">It may have been deleted.</p>
      </PageShell>
    );
  }

  const { epic } = snapshot;
  // The fit leaves the panel's width, its 14px inset and 14px of clear space, as the run page's does.
  const insetRight = isDocked && panel.open ? PANEL_WIDTH + 28 : 0;

  return (
    <PageShell fill {...pageEnter}>
      {/* "Roadmap", as on the list and the boards: an Epic's own title beside these controls would
          collapse on a tablet with the nav pinned, so the Epic is the trail's last crumb. */}
      <PageHeader
        title="Roadmap"
        data-testid="roadmap-graph-heading"
        enterIndex={0}
        breadcrumb={
          <RoadmapBreadcrumb variant="inline" root epic={{ id: epic.id, title: epic.title }} className="min-w-0" />
        }
      >
        <RoadmapViewControls
          level="epic"
          view="graph"
          focusedEpicId={epic.id}
          focusedStoryId={outgoingFocus.storyId}
        />
      </PageHeader>

      <RoadmapGraphLegend className="mt-3 motion-enter" style={enterStyle(1)} />

      <div
        ref={workRef}
        onKeyDown={onWorkKeyDown}
        className="motion-enter relative mt-3 min-h-0 flex-1"
        style={enterStyle(2)}
      >
        <RoadmapGraph
          snapshot={snapshot}
          selectedId={selectedId}
          // On a phone the readable zoom centres on the first blocked item, else on the top of the tree.
          focusNodeId={blocked[0]?.id ?? null}
          compact={isMobile}
          insetRight={insetRight}
          animateRefit={!panel.instant && !crossedBreakpoint}
          onNodeSelect={(detail) => select(detail?.item.id ?? null)}
        />
        <SidePanel
          docked={isDocked}
          open={isDocked ? panel.open : !!selected}
          instant={panel.instant}
          onClose={closePanel}
          title={isDocked ? "Item details" : (selected?.item.title ?? "Item details")}
          hideTitle={!isDocked}
          closeLabel="Close item details"
          closeTestId="roadmap-graph-detail-close"
          closeRef={closeRef}
          data-testid="roadmap-graph-panel"
          sheetTestId="roadmap-graph-mobile-detail-overlay"
          reopen={{ label: "Details", "data-testid": "roadmap-graph-panel-open-button", onClick: openPanel, ref: pillRef }}
        >
          <div key={selectedId ?? "empty"} className="motion-swap" data-instant={swapInstant || undefined}>
            {selected ? (
              <RoadmapGraphDetailPanel
                detail={selected}
                epicId={epic.id}
                dependencies={snapshot.dependencies}
                blockableItems={blockableItems}
                externalBlockers={snapshot.externalBlockers}
              />
            ) : (
              isDocked && <RoadmapGraphPanelEmpty snapshot={snapshot} onSelect={(id) => select(id)} />
            )}
          </div>
        </SidePanel>
      </div>
    </PageShell>
  );
}
