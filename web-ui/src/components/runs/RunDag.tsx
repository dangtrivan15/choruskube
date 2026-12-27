import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ReactFlow,
  Controls,
  MarkerType,
  type Node,
  type Edge,
  type NodeMouseHandler,
  type OnMove,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

import type { RunResponse, NodeExecutionResponse, GraphSnapshot } from "@/lib/types";
import { getEdgeColor } from "@/lib/dagLayout";
import { declaresKinds, edgePorts, endNodeStatus, isEndNode, isHubEdge, isRoutingHub } from "@/lib/edgeKinds";
import {
  computeElkLayout,
  elkEdgeId,
  ELK_NODE_HEIGHT,
  ELK_NODE_WIDTH,
  type ElkLayoutResult,
  type ElkPoint,
} from "@/lib/elkLayout";
import DagNode, { type DagNodeData } from "./DagNode";
import DagEdge, { type DagEdgeData } from "./DagEdge";
import DagViewportController from "./DagViewportController";

interface RunDagProps {
  run: RunResponse;
  onNodeSelect: (nodeId: string | null) => void;
  /** The currently-selected node (from the page's URL state) — reflected on the canvas via each
   * flow node's `selected` flag, which also drives `DagNode`'s `data-selected` marker and ring. */
  selectedNodeId?: string | null;
  /** The node the viewport controller centres on when a readable fit can't show the whole graph. */
  focusNodeId?: string | null;
  /** Phone tier — caps the viewport at a readable zoom and enlarges the on-canvas zoom/fit controls. */
  compact?: boolean;
  /** Resets the viewport controller's "has the user moved it" state and re-applies once more —
   * the run id, so switching to a different run (even of the same template, hence the same
   * topology key) doesn't inherit the previous run's pan/zoom. */
  viewportKey?: string;
  /** Px kept clear on the right of the fit, for the floating node panel. */
  fitInsetRight?: number;
  /** Eases a change of `fitInsetRight` instead of jumping. */
  animateRefit?: boolean;
  /** Nodes rise in after the page's own elements; the playground leaves it off. */
  enterMotion?: boolean;
}

const nodeTypes = { dag: DagNode };
const edgeTypes = { dag: DagEdge };

/** Statuses considered "active" for edge highlighting — must match DagNode's pulse set. */
const ACTIVE_EDGE_TARGET_STATUSES = new Set(["running", "finalizing", "awaiting_human"]);

/** Edge conditions that semantically represent a failure / rejection branch. */
const NEGATIVE_EDGE_CONDITIONS = new Set(["rejected", "failed"]);

function findLatestExecution(
  executions: NodeExecutionResponse[],
  templateNodeId: string,
): NodeExecutionResponse | undefined {
  let latest: NodeExecutionResponse | undefined;
  for (const exec of executions) {
    if (exec.templateNodeId === templateNodeId) {
      if (!latest || exec.iteration > latest.iteration) latest = exec;
    }
  }
  return latest;
}

/** Stable hash of graph topology — recomputed only on snapshot structure change. */
function buildTopologyKey(snapshot: GraphSnapshot | null): string {
  if (!snapshot) return "empty";
  const nodes = snapshot.nodes
    .map((n) => `${n.template_node_id}`)
    .sort()
    .join("|");
  const edges = snapshot.edges
    .map((e) => `${e.source_node_id}->${e.target_node_id}:${e.condition ?? ""}:${e.kind ?? ""}`)
    .sort()
    .join("|");
  return `${nodes}#${edges}`;
}

/**
 * Fallback layout when ELK fails: nodes stacked vertically by index, straight
 * edges between node centres. Intentionally ugly — signals to a developer that
 * something went wrong with ELK. Authored positions are no longer available
 * since position_x/y were removed from the snapshot.
 */
function buildFallbackLayout(snapshot: GraphSnapshot): ElkLayoutResult {
  const nodes = new Map(
    snapshot.nodes.map((n, idx) => [n.template_node_id, { x: 0, y: idx * (ELK_NODE_HEIGHT + 30) }] as const),
  );
  const edges = new Map(
    snapshot.edges.map((e) => {
      const srcPos = nodes.get(e.source_node_id) ?? { x: 0, y: 0 };
      const tgtPos = nodes.get(e.target_node_id) ?? { x: 0, y: 0 };
      const points: ElkPoint[] = [
        { x: srcPos.x + ELK_NODE_WIDTH / 2, y: srcPos.y + ELK_NODE_HEIGHT / 2 },
        { x: tgtPos.x + ELK_NODE_WIDTH / 2, y: tgtPos.y + ELK_NODE_HEIGHT / 2 },
      ];
      return [elkEdgeId(e.source_node_id, e.target_node_id, e.condition), { points }] as const;
    }),
  );
  return { nodes, edges };
}

export default function RunDag({
  run,
  onNodeSelect,
  selectedNodeId = null,
  focusNodeId = null,
  compact = false,
  viewportKey = "",
  fitInsetRight = 0,
  animateRefit = false,
  enterMotion = false,
}: RunDagProps) {
  const snapshot = run.graphSnapshot;

  const topologyKey = useMemo(() => buildTopologyKey(snapshot), [snapshot]);

  const [layout, setLayout] = useState<ElkLayoutResult | null>(null);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    if (!snapshot) {
      setLayout(null);
      setFallback(false);
      return;
    }
    let cancelled = false;
    setFallback(false);
    computeElkLayout(snapshot)
      .then((result) => {
        if (!cancelled) setLayout(result);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("ELK layout failed", err);
        setLayout(buildFallbackLayout(snapshot));
        setFallback(true);
      });
    return () => {
      cancelled = true;
    };
    // Re-layout only when topology changes — not on status updates.
  }, [topologyKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const { nodes, edges } = useMemo(() => {
    if (!snapshot) {
      return { nodes: [] as Node<DagNodeData>[], edges: [] as Edge<DagEdgeData>[] };
    }
    if (!layout) {
      // Pre-layout: ELK promise not yet resolved (~100 ms). Render an empty canvas
      // so there is no misleading flash of incorrectly positioned nodes.
      return { nodes: [] as Node<DagNodeData>[], edges: [] as Edge<DagEdgeData>[] };
    }

    // Build per-source-template-node sets of fired edge IDs from the latest
    // execution of each node. The orchestrator persists `traversedEdgeIds`
    // when it fires edges; the UI never re-derives the rule. `null` (row
    // predates V55, or node still running) is treated as "no edges fired".
    const statusByNode = new Map<string, string>();
    const firedEdgesBySource = new Map<string, Set<string>>();
    const flowNodes: Node<DagNodeData>[] = snapshot.nodes.map((sn, snapshotIndex) => {
      const enter = enterMotion ? { enterIndex: 2 + snapshotIndex } : {};
      const pos = layout.nodes.get(sn.template_node_id) ?? { x: 0, y: 0 };
      if (isEndNode(sn)) {
        // End never executes; it reports the run's outcome and is never a detail-panel target.
        const status = endNodeStatus(run.status);
        statusByNode.set(sn.template_node_id, status);
        return {
          id: sn.template_node_id,
          type: "dag",
          position: { x: pos.x, y: pos.y },
          selected: false,
          selectable: false,
          data: { label: sn.label, executorType: sn.executor_type, status, iteration: 0, isEnd: true, ...enter },
        };
      }
      const exec = findLatestExecution(run.nodeExecutions, sn.template_node_id);
      const status = exec?.status ?? "pending";
      statusByNode.set(sn.template_node_id, status);
      if (exec?.traversedEdgeIds) {
        firedEdgesBySource.set(sn.template_node_id, new Set(exec.traversedEdgeIds));
      }
      return {
        id: sn.template_node_id,
        type: "dag",
        position: { x: pos.x, y: pos.y },
        selected: sn.template_node_id === selectedNodeId,
        data: {
          label: sn.label,
          executorType: sn.executor_type,
          status,
          iteration: exec?.iteration ?? 0,
          ...(isRoutingHub(sn) ? { isRoutingHub: true } : {}),
          ...enter,
        },
      };
    });

    const declared = declaresKinds(snapshot);
    const everFired = new Set(run.nodeExecutions.flatMap((e) => e.traversedEdgeIds ?? []));
    const stateById = new Map((run.edgeStates ?? []).map((es) => [es.templateEdgeId, es.state] as const));

    const activeNodeIds = new Set<string>();
    for (const [id, status] of statusByNode) {
      if (ACTIVE_EDGE_TARGET_STATUSES.has(status)) activeNodeIds.add(id);
    }

    const flowEdges: Edge<DagEdgeData>[] = snapshot.edges
      .flatMap((se): Edge<DagEdgeData>[] => {
        const id = elkEdgeId(se.source_node_id, se.target_node_id, se.condition);
        const route = layout.edges.get(id);
        if (!route) return [];
        const state = stateById.get(se.template_edge_id) ?? null;
        // Hub edges are drawn only once they matter, so a Supervisor's fan-out does not bury the graph.
        if (
          isHubEdge(se) &&
          !(
            everFired.has(se.template_edge_id) ||
            state === "arrived" ||
            selectedNodeId === se.source_node_id ||
            selectedNodeId === se.target_node_id
          )
        ) {
          return [];
        }
        const ports = edgePorts(se, declared);
        const targetStatus = statusByNode.get(se.target_node_id) ?? "pending";
        const targetActive = activeNodeIds.has(se.target_node_id);
        const edgeFired = firedEdgesBySource.get(se.source_node_id)?.has(se.template_edge_id) ?? false;
        const isRunningEdge = targetActive && edgeFired;
        const isFlowing = edgeFired && (targetStatus === "running" || targetStatus === "finalizing");
        const isNegative = NEGATIVE_EDGE_CONDITIONS.has(se.condition ?? "");
        // Colour rule:
        //   - fired + negative condition  → red (--status-error)
        //   - fired + active target       → target's status colour
        //   - everything else             → muted neutral
        // `isActive` keeps the colour and weight of an edge into any active node; only
        // `isFlowing` moves the dash.
        const effectiveStatus =
          edgeFired && isNegative ? "failed" : isRunningEdge ? targetStatus : "pending";
        const edge: Edge<DagEdgeData> = {
          id,
          source: se.source_node_id,
          target: se.target_node_id,
          sourceHandle: ports.sourceHandle,
          targetHandle: ports.targetHandle,
          type: "dag",
          className: `dag-edge--${se.kind ?? "undeclared"}`,
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: getEdgeColor(effectiveStatus),
            width: 20,
            height: 20,
          },
          data: {
            condition: se.condition,
            kind: se.kind ?? null,
            state,
            effectiveStatus,
            isActive: isRunningEdge,
            isFlowing,
            quiet:
              se.kind === "send_back" &&
              !(
                everFired.has(se.template_edge_id) ||
                state === "arrived" ||
                selectedNodeId === se.source_node_id ||
                selectedNodeId === se.target_node_id
              ),
            points: route.points,
            labelPosition: route.label
              ? { x: route.label.x + route.label.width / 2, y: route.label.y + route.label.height / 2 }
              : undefined,
          },
        };
        return [edge];
      });

    return { nodes: flowNodes, edges: flowEdges };
  }, [layout, run.nodeExecutions, run.edgeStates, run.status, snapshot, selectedNodeId, enterMotion]);

  const onNodeClick: NodeMouseHandler<Node<DagNodeData>> = useCallback(
    (_event, node) => {
      if (node.data.isEnd) return;
      onNodeSelect(node.id);
    },
    [onNodeSelect],
  );
  const onPaneClick = useCallback(() => onNodeSelect(null), [onNodeSelect]);

  // Whether the user has moved the view — by gesture, wheel, or a zoom/fit control — since the
  // viewport controller last reset it (the controller clears it whenever `resetKey` changes).
  const userMovedRef = useRef(false);
  const resetKey = `${viewportKey}#${topologyKey}`;

  // Compared against the current key rather than reset by an effect: this component's effects
  // run after the controller's, so a reset here would overwrite the controller's same-commit apply.
  const [appliedViewportKey, setAppliedViewportKey] = useState<string | null>(null);
  const viewportReady = appliedViewportKey === resetKey;

  const onMove: OnMove = useCallback(
    (event) => {
      // `event` is null for a programmatic move (including the controller's own
      // `setViewport`) — only a real user gesture should stop further re-applies.
      if (event) userMovedRef.current = true;
    },
    [],
  );
  const markUserMoved = useCallback(() => {
    userMovedRef.current = true;
  }, []);

  return (
    <div
      data-testid="run-dag-container"
      className="h-full w-full"
      data-elk-ready={layout && !fallback ? "true" : "false"}
      data-elk-fallback={fallback ? "true" : "false"}
      data-viewport-ready={viewportReady ? "true" : "false"}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodeClick={onNodeClick}
        onPaneClick={onPaneClick}
        onMove={onMove}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={true}
        minZoom={0.25}
        maxZoom={2}
        proOptions={{ hideAttribution: true }}
      >
        <DagViewportController
          resetKey={resetKey}
          focusNodeId={focusNodeId}
          compact={compact}
          insetRight={fitInsetRight}
          animateRefit={animateRefit}
          userMovedRef={userMovedRef}
          onApplied={setAppliedViewportKey}
        />
        <Controls
          showInteractive={false}
          className={compact ? "[&_button]:h-9 [&_button]:w-9" : undefined}
          onZoomIn={markUserMoved}
          onZoomOut={markUserMoved}
          onFitView={markUserMoved}
        />
      </ReactFlow>
    </div>
  );
}
