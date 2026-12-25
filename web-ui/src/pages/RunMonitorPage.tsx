import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router";
import { PanelRightOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useRun } from "@/hooks/useRuns";
import { useRunSubscription } from "@/hooks/useRunSubscription";
import { useGateStamps } from "@/hooks/useGateStamps";
import { useResizable } from "@/hooks/useResizable";
import { useMobileBreakpoint } from "@/hooks/useMobileBreakpoint";
import { useMediaQuery, DOCKED_PANEL_QUERY } from "@/hooks/useMediaQuery";
import { usePageEnter } from "@/hooks/usePageEnter";
import { useFullBleedMain } from "@/components/layout/MainLayoutContext";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import RunHeader from "@/components/runs/RunHeader";
import RunAttentionBanner from "@/components/runs/RunAttentionBanner";
import { RunSummaryMobileBar, RunSummaryDetails } from "@/components/runs/RunSummary";
import type { AttentionNodeRef } from "@/components/runs/RunSummary";
import RunDag from "@/components/runs/RunDag";
import DetailPanel from "@/components/runs/DetailPanel";
import NodeDetailEmptyState from "@/components/runs/NodeDetailEmptyState";
import BottomSheet from "@/components/ui/BottomSheet";
import { SidePanel } from "@/components/ui/SidePanel";
import { BackLink } from "@/components/ui/BackLink";
import { ListState } from "@/components/ui/ListState";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { lastInputWasKeyboard } from "@/lib/inputModality";
import { enterStyle } from "@/lib/motion";
import { classifyActiveNodes, pickFocusNode, attentionKind } from "@/lib/runFocus";
import { pendingStamp } from "@/lib/gateStamps";
import { runTitle } from "@/lib/runTitle";
import { cn } from "@/lib/utils";
import { formatNodeLabel } from "@/lib/nodeLabel";
import type { RunResponse } from "@/lib/types";

/** The `?node=` value, valid only when it names a node in the run's current snapshot. */
function resolveSelectedNodeId(run: RunResponse | undefined, raw: string | null): string | null {
  if (!raw || !run?.graphSnapshot) return null;
  return run.graphSnapshot.nodes.some((n) => n.template_node_id === raw) ? raw : null;
}

function buildAttentionNode(run: RunResponse): AttentionNodeRef | null {
  const node = classifyActiveNodes(run).attention[0];
  if (!node) return null;
  const kind = attentionKind(run, node.template_node_id);
  if (!kind) return null;
  return { templateNodeId: node.template_node_id, label: node.label, kind };
}

export default function RunMonitorPage() {
  const { id } = useParams<{ id: string }>();
  useFullBleedMain();
  // The route keeps this element mounted across ids, so the key is what lets a jump to another run
  // re-read the page enter and start its panel, swap and drag state afresh.
  return <RunMonitor key={id} id={id!} />;
}

function RunMonitor({ id }: { id: string }) {
  const { data: run, isLoading, isError, error, refetch } = useRun(id);
  const { data: gateStamps } = useGateStamps(run?.id ?? "");
  useRunSubscription(id);
  const pageEnter = usePageEnter();

  const isMobile = useMobileBreakpoint();
  const isDocked = useMediaQuery(DOCKED_PANEL_QUERY);

  const [searchParams, setSearchParams] = useSearchParams();
  const selectedNodeId = resolveSelectedNodeId(run, searchParams.get("node"));

  // Held in memory, not storage: a reload shows the panel again.
  const [panel, setPanel] = useState({ open: true, instant: false });
  const [swapInstant, setSwapInstant] = useState(pageEnter["data-page-enter"] === "instant");
  const [infoOpen, setInfoOpen] = useState(false);

  const workRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const focusPillRef = useRef(false);
  const focusLabelForRef = useRef<string | null>(null);

  const resize = useResizable({
    side: "left",
    defaultWidth: 330,
    minWidth: 240,
    maxWidth: 600,
    storageKey: "detail-panel-width",
  });

  // The fit leaves the panel's width plus its 14px inset and 14px of clear space. A drag holds the
  // inset it started with and the graph re-fits once, instantly, when it ends. Crossing the docked
  // breakpoint re-fits instantly too: only the panel opening or closing animates.
  const liveFitInset = isDocked && panel.open ? resize.width + 28 : 0;
  const [dragStartInset, setDragStartInset] = useState<number | null>(null);
  const dragging = resize.isDragging;
  useEffect(() => {
    if (!dragging) setDragStartInset(null);
  }, [dragging]);
  const fitInsetRight = dragging && dragStartInset !== null ? dragStartInset : liveFitInset;
  function startResize(e: React.PointerEvent) {
    setDragStartInset(liveFitInset);
    resize.handlePointerDown(e);
  }
  // Lags a render behind `isDocked`, so the render that crosses the breakpoint sees the change.
  const [seenDocked, setSeenDocked] = useState(isDocked);
  useEffect(() => setSeenDocked(isDocked), [isDocked]);
  const crossedBreakpoint = seenDocked !== isDocked;

  // `quiet` is the auto-focus on load: it never takes focus, but motion still follows the last input.
  function select(nodeId: string | null, quiet = false) {
    const keyboard = lastInputWasKeyboard();
    const next = new URLSearchParams(searchParams);
    if (nodeId) next.set("node", nodeId);
    else next.delete("node");
    setSearchParams(next, { replace: true });
    setSwapInstant(keyboard);
    focusLabelForRef.current = keyboard && !quiet && nodeId ? nodeId : null;
    if (nodeId !== null) setPanel({ open: true, instant: keyboard });
  }

  function closePanel() {
    const keyboard = lastInputWasKeyboard();
    focusPillRef.current = keyboard && isDocked;
    setPanel((p) => ({ open: isDocked ? false : p.open, instant: keyboard }));
    select(null);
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

  // The swap remounts the panel's content, so a keyboard swap lands focus on the new node's heading.
  useEffect(() => {
    if (!isDocked || !selectedNodeId || focusLabelForRef.current !== selectedNodeId) return;
    focusLabelForRef.current = null;
    workRef.current?.querySelector<HTMLElement>('[data-testid="detail-node-label"]')?.focus();
  }, [isDocked, selectedNodeId]);

  function onWorkKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "Escape" || !isDocked || !selectedNodeId || e.defaultPrevented) return;
    const target = e.target as HTMLElement;
    // A portaled dialog or menu bubbles its keydown here through React but is outside this DOM subtree.
    if (!e.currentTarget.contains(target)) return;
    if (target.closest("input, textarea, select, [contenteditable]")) return;
    const focusWasInPanel = !!target.closest('[data-testid="run-node-panel"]');
    select(null);
    if (focusWasInPanel) closeRef.current?.focus();
  }

  // A graph re-measure can drop focus to `body`, where no work-area handler sees Escape.
  const bodyEscapeRef = useRef({ isDocked, selectedNodeId, select });
  bodyEscapeRef.current = { isDocked, selectedNodeId, select };
  useEffect(() => {
    function onDocumentKeyDown(e: KeyboardEvent) {
      const { isDocked, selectedNodeId, select } = bodyEscapeRef.current;
      if (e.key !== "Escape" || e.target !== document.body) return;
      if (!isDocked || !selectedNodeId || e.defaultPrevented) return;
      select(null);
    }
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => document.removeEventListener("keydown", onDocumentKeyDown);
  }, []);

  const focusNodeId = useMemo(() => (run ? pickFocusNode(run) : null), [run]);
  const attentionNode = useMemo(() => (run ? buildAttentionNode(run) : null), [run]);

  // Applies at most once per run id, on the docked tier only: a reload or a live update never
  // re-triggers it, and deselecting afterward doesn't bring it back without reloading.
  const autoFocusedRunIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!run) return;
    if (autoFocusedRunIdRef.current === run.id) return;
    autoFocusedRunIdRef.current = run.id;
    if (isDocked && selectedNodeId === null && focusNodeId) select(focusNodeId, true);
    // `select` is re-created every render (it closes over `searchParams`); the ref guard, not
    // the dependency list, is what keeps this to once per run id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.id, isDocked, selectedNodeId, focusNodeId]);

  if (isLoading) {
    return (
      <PageShell>
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-[500px] w-full" />
      </PageShell>
    );
  }
  if (!run && isError && !(error instanceof ApiError && error.status === 404)) {
    return (
      <PageShell>
        <PageHeader title="Run" />
        <ListState
          status="error"
          error="Failed to load this run."
          errorTestId="run-load-error"
          onRetry={() => refetch()}
        />
      </PageShell>
    );
  }
  if (!run) {
    return (
      <PageShell>
        <PageHeader title="Run not found" data-testid="run-not-found" />
        <BackLink to="/runs">Back to Runs</BackLink>
      </PageShell>
    );
  }

  const heldApproval = pendingStamp(gateStamps, run.status);
  const selectedNodeSnapshot = selectedNodeId
    ? run.graphSnapshot?.nodes.find((n) => n.template_node_id === selectedNodeId)
    : undefined;
  const sheetTitle = selectedNodeSnapshot ? formatNodeLabel(selectedNodeSnapshot.label) : "Node details";

  return (
    <div {...pageEnter} className={cn("flex h-full flex-col", resize.isDragging && "select-none")}>
      <div className={isMobile ? undefined : "px-4 pt-4 md:px-6 md:pt-5"}>
        <RunHeader
          key={run.id}
          run={run}
          compact={isMobile}
          heldApproval={heldApproval}
          onSelectNode={select}
        />
      </div>
      {isMobile ? (
        <div className="motion-enter" style={enterStyle(1)}>
          <RunSummaryMobileBar
            run={run}
            title={runTitle(run)}
            attentionNode={attentionNode}
            heldApproval={heldApproval}
            onOpenInfo={() => setInfoOpen(true)}
            onSelectNode={select}
          />
        </div>
      ) : (
        <RunAttentionBanner
          run={run}
          onSelectNode={select}
          className="mx-4 mt-3 md:mx-6 motion-enter"
          style={enterStyle(1)}
        />
      )}

      <div ref={workRef} onKeyDown={onWorkKeyDown} className="relative mt-3 min-h-0 flex-1">
        <RunDag
          run={run}
          onNodeSelect={select}
          selectedNodeId={selectedNodeId}
          focusNodeId={focusNodeId}
          compact={isMobile}
          viewportKey={run.id}
          fitInsetRight={fitInsetRight}
          animateRefit={!panel.instant && dragStartInset === null && !crossedBreakpoint}
          enterMotion
        />
        <SidePanel
          docked={isDocked}
          open={isDocked ? panel.open : !!selectedNodeId}
          instant={panel.instant}
          onClose={closePanel}
          title={isDocked ? "Node details" : sheetTitle}
          hideTitle={!isDocked}
          closeLabel="Close node details"
          closeTestId="detail-panel-close-button"
          closeRef={closeRef}
          width={resize.width}
          resize={{ isDragging: resize.isDragging, onPointerDown: startResize }}
          data-testid="run-node-panel"
          sheetTestId="mobile-detail-overlay"
        >
          <div key={selectedNodeId ?? "empty"} className="motion-swap" data-instant={swapInstant || undefined}>
            {selectedNodeId ? (
              <DetailPanel run={run} nodeId={selectedNodeId} />
            ) : (
              isDocked && <NodeDetailEmptyState run={run} onSelectNode={select} />
            )}
          </div>
        </SidePanel>
        {isDocked && !panel.open && (
          <Button
            variant="ghost"
            size="sm"
            ref={pillRef}
            data-testid="detail-panel-open-button"
            className="absolute right-3.5 top-0 z-10 rounded-full bg-popover shadow-overlay hover:bg-[color-mix(in_srgb,var(--foreground)_7%,var(--popover))]"
            onClick={openPanel}
          >
            <PanelRightOpen data-icon="inline-start" />
            Details
          </Button>
        )}
        {resize.isDragging && <div className="absolute inset-0 z-20" />}
      </div>

      {isMobile && (
        <BottomSheet
          open={infoOpen}
          onOpenChange={setInfoOpen}
          title="Run info"
          data-testid="run-info-sheet"
        >
          <RunSummaryDetails run={run} />
        </BottomSheet>
      )}
    </div>
  );
}
