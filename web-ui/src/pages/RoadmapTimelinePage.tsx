import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { useRoadmapTimeline } from "@/hooks/useRoadmapTimeline";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import { useMobileBreakpoint } from "@/hooks/useMobileBreakpoint";
import { useMediaQuery, DOCKED_PANEL_QUERY } from "@/hooks/useMediaQuery";
import { usePageEnter } from "@/hooks/usePageEnter";
import { parseFocusParams, focusToSearchParamsInit, type RoadmapFocus } from "@/lib/roadmapFocus";
import { lastInputWasKeyboard } from "@/lib/inputModality";
import { enterStyle } from "@/lib/motion";
import RoadmapTimeline from "@/components/roadmap/RoadmapTimeline";
import RoadmapTimelineDetailPanel from "@/components/roadmap/RoadmapTimelineDetailPanel";
import RoadmapTimelinePanelEmpty from "@/components/roadmap/RoadmapTimelinePanelEmpty";
import RoadmapViewControls from "@/components/roadmap/RoadmapViewControls";
import { SidePanel } from "@/components/ui/SidePanel";
import { Skeleton } from "@/components/ui/skeleton";
import { ListState, listStatus } from "@/components/ui/ListState";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";

/** The docked panel's width (SidePanel's default). */
const PANEL_WIDTH = 330;

/**
 * Roadmap Timeline View — Epics as horizontal swimlanes with their Stories plotted along a
 * shared time axis, beside the run page's floating item panel, which opens on what is blocked or
 * stalled. Fetches the aggregate `GET /api/v1/roadmap/timeline` endpoint (the whole org roadmap in
 * one request).
 */
export default function RoadmapTimelinePage() {
  const { data, isLoading, isError, refetch } = useRoadmapTimeline();
  const [searchParams, setSearchParams] = useSearchParams();
  const isMobile = useMobileBreakpoint();
  const isDocked = useMediaQuery(DOCKED_PANEL_QUERY);
  useRoadmapSubscription();
  const pageEnter = usePageEnter(!isLoading);

  // Held in memory, not storage: a reload shows the panel again.
  const [panel, setPanel] = useState({ open: true, instant: false });
  const [swapInstant, setSwapInstant] = useState(pageEnter["data-page-enter"] === "instant");

  const workRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const focusPillRef = useRef(false);
  const focusTitleForRef = useRef<string | null>(null);

  // The router commits a search-param change in a transition, a render after `setPanel`. The focus
  // asked for stands in until then, so the canvas sees the panel and the focus change in one render:
  // apart, a close skips its refit and a pick on a hidden panel refits, then pans.
  const [requestedFocus, setRequestedFocus] = useState<RoadmapFocus | null>(null);
  useEffect(() => setRequestedFocus(null), [searchParams]);
  const rawFocus = requestedFocus ?? parseFocusParams(searchParams);
  // A URL-carried id that doesn't resolve against the freshly-fetched data (deleted, garbage, or
  // simply an id from a different org — the Negative/security case) is treated as "nothing
  // focused" rather than partially rendered or thrown on, all the way out to the switcher: an
  // unresolved epic must not leave Graph looking enabled for an Epic that isn't really there.
  const focusedEpic = data?.epics.find((e) => e.id === rawFocus.epicId);
  const focusedEpicId = focusedEpic?.id;
  const focusedStory = focusedEpic?.stories.find((s) => s.id === rawFocus.storyId);
  const focusedStoryId = focusedStory?.id;
  const focusedId = focusedStoryId ?? focusedEpicId ?? null;
  const hasEpics = !!data && data.epics.length > 0;

  // Lags a render behind `isDocked`, so the render that crosses the breakpoint sees the change and
  // re-fits at once: only the panel opening or closing animates.
  const [seenDocked, setSeenDocked] = useState(isDocked);
  useEffect(() => setSeenDocked(isDocked), [isDocked]);
  const crossedBreakpoint = seenDocked !== isDocked;

  function focus(epicId: string, storyId?: string) {
    const keyboard = lastInputWasKeyboard();
    // history replace, not push — ordinary lane/marker browsing shouldn't balloon the
    // back-button history the way a `push` on every click would.
    setSearchParams(focusToSearchParamsInit({ epicId, storyId }), { replace: true });
    setRequestedFocus(storyId ? { epicId, storyId } : { epicId });
    setSwapInstant(keyboard);
    focusTitleForRef.current = keyboard ? (storyId ?? epicId) : null;
    setPanel({ open: true, instant: keyboard });
  }

  function clearFocus() {
    setSearchParams({}, { replace: true });
    setRequestedFocus({});
    setSwapInstant(lastInputWasKeyboard());
  }

  function closePanel() {
    const keyboard = lastInputWasKeyboard();
    focusPillRef.current = keyboard && isDocked;
    // The sheet's dismiss leaves the docked panel's own state alone, for a window made wider.
    setPanel((p) => ({ open: isDocked ? false : p.open, instant: keyboard }));
    clearFocus();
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
    if (!isDocked || !focusedId || focusTitleForRef.current !== focusedId) return;
    focusTitleForRef.current = null;
    workRef.current?.querySelector<HTMLElement>('[data-testid="roadmap-timeline-detail-title"]')?.focus();
  }, [isDocked, focusedId]);

  function onWorkKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "Escape" || !isDocked || !focusedId || e.defaultPrevented) return;
    const target = e.target as HTMLElement;
    // A portaled dialog or menu bubbles its keydown here through React but is outside this DOM subtree.
    if (!e.currentTarget.contains(target)) return;
    if (target.closest("input, textarea, select, [contenteditable]")) return;
    const focusWasInPanel = !!target.closest('[data-testid="roadmap-timeline-panel"]');
    clearFocus();
    if (focusWasInPanel) closeRef.current?.focus();
  }

  // A pick from the panel's list unmounts the row it came from, dropping focus to `body`, where no
  // work-area handler sees Escape.
  const bodyEscapeRef = useRef({ isDocked, focusedId, clearFocus });
  bodyEscapeRef.current = { isDocked, focusedId, clearFocus };
  useEffect(() => {
    function onDocumentKeyDown(e: KeyboardEvent) {
      const { isDocked, focusedId, clearFocus } = bodyEscapeRef.current;
      if (e.key !== "Escape" || e.target !== document.body) return;
      if (!isDocked || !focusedId || e.defaultPrevented) return;
      clearFocus();
    }
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => document.removeEventListener("keydown", onDocumentKeyDown);
  }, []);

  if (isLoading) {
    return (
      <PageShell fill {...pageEnter}>
        <Skeleton className="h-6 w-40" />
        <Skeleton className="mt-4 min-h-0 w-full flex-1" />
      </PageShell>
    );
  }

  // The fit leaves the panel's width, its 14px inset and 14px of clear space, as the run page's does.
  const insetRight = isDocked && panel.open && hasEpics ? PANEL_WIDTH + 28 : 0;

  return (
    <PageShell fill {...pageEnter}>
      {/* The timeline is a roadmap view, so it shares "Roadmap" with the list and the boards; the
          pressed Timeline segment names it. */}
      <PageHeader title="Roadmap" data-testid="roadmap-timeline-heading" enterIndex={0}>
        <RoadmapViewControls
          level="epic"
          view="timeline"
          focusedEpicId={focusedEpicId}
          focusedStoryId={focusedStoryId}
        />
      </PageHeader>

      <div
        ref={workRef}
        onKeyDown={onWorkKeyDown}
        className="motion-enter relative mt-4 min-h-0 flex-1"
        style={enterStyle(1)}
      >
        <ListState
          status={listStatus({ isLoading, isError, data }, !hasEpics)}
          error="Failed to load epics."
          onRetry={() => refetch()}
          empty={{
            title: "No epics yet. Create one from the Roadmap list to see it on the timeline.",
            "data-testid": "roadmap-timeline-empty",
          }}
        >
          {data && (
            <RoadmapTimeline
              data={data}
              focusedEpicId={focusedEpicId}
              focusedStoryId={focusedStoryId}
              onFocusChange={focus}
              insetRight={insetRight}
              compact={isMobile}
              animateRefit={!panel.instant && !crossedBreakpoint}
            />
          )}
        </ListState>
        {hasEpics && (
          <SidePanel
            docked={isDocked}
            open={isDocked ? panel.open : !!focusedEpic}
            instant={panel.instant}
            onClose={closePanel}
            title={isDocked ? "Item details" : ((focusedStory ?? focusedEpic)?.title ?? "Item details")}
            hideTitle={!isDocked}
            closeLabel="Close item details"
            closeTestId="roadmap-timeline-detail-close"
            closeRef={closeRef}
            data-testid="roadmap-timeline-panel"
            sheetTestId="roadmap-timeline-mobile-detail-overlay"
            reopen={{ label: "Details", "data-testid": "roadmap-timeline-panel-open-button", onClick: openPanel, ref: pillRef }}
          >
            <div key={focusedId ?? "empty"} className="motion-swap" data-instant={swapInstant || undefined}>
              {focusedEpic ? (
                <RoadmapTimelineDetailPanel epic={focusedEpic} story={focusedStory} onFocus={focus} />
              ) : (
                isDocked && data && <RoadmapTimelinePanelEmpty data={data} onFocus={focus} />
              )}
            </div>
          </SidePanel>
        )}
      </div>
    </PageShell>
  );
}
