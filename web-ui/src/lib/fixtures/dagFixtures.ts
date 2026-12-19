import type { EdgeState, EdgeStateEntry, GraphSnapshot, NodeExecutionResponse, RunResponse, SnapshotEdge } from "@/lib/types";

const ts = "2026-05-04T00:00:00Z";

/**
 * Each entry is either a status string (decision defaults to `null`) or a
 * `{ status, decision }` tuple — the decision drives which outgoing edges
 * "fired" in the simulated run, mirroring the orchestrator's rule so the
 * playground can render highlighted edges without the real backend.
 */
type NodeState = string | { status: string; decision?: string | null };

/** Fixture authoring shape: edges omit `template_edge_id` (synthesized below). */
type FixtureEdge = Omit<SnapshotEdge, "template_edge_id">;
type FixtureSnapshot = {
  nodes: GraphSnapshot["nodes"];
  edges: FixtureEdge[];
};

/** Stable synthetic edge id used by fixtures (real edges are uuids). */
function edgeId(e: FixtureEdge): string {
  return `e-${e.source_node_id}-${e.condition ?? "_null_"}-${e.target_node_id}`;
}

/**
 * Mirrors `orchestrator/internal/workflow/graph.go EvaluateEdges` for a single
 * source: unconditional edges always fire, conditional edges fire when the
 * decision matches (case-insensitive). Fixture-only — production never
 * re-derives this rule.
 */
function firedEdgeIdsFor(
  source: string,
  decision: string | null,
  edges: FixtureEdge[],
): string[] {
  const outgoing = edges.filter((e) => e.source_node_id === source);
  if (outgoing.length === 0) return [];
  const dec = decision?.toLowerCase() ?? "";
  return outgoing
    .filter((e) => e.condition === null || e.condition.toLowerCase() === dec)
    .map(edgeId);
}

function snapshotRun(
  name: string,
  snapshot: FixtureSnapshot,
  executionsByNode: Record<string, NodeState>,
): RunResponse {
  // Inject stable synthetic IDs into the snapshot edges so the simulated
  // `traversedEdgeIds` below references them.
  const edgesWithIds: SnapshotEdge[] = snapshot.edges.map((e) => ({ ...e, template_edge_id: edgeId(e) }));
  const snapshotWithIds: GraphSnapshot = { nodes: snapshot.nodes, edges: edgesWithIds };

  // The Supervisor and End run only when something sends work to them; a pending one has no row.
  const hasExecution = (n: GraphSnapshot["nodes"][number]) =>
    n.template_node_id in executionsByNode || (n.config_overrides?.routing_hub !== true && n.config_overrides?.end !== true);

  const nodeExecutions: NodeExecutionResponse[] = snapshot.nodes.filter(hasExecution).map((n) => {
    const raw = executionsByNode[n.template_node_id];
    const state: { status: string; decision?: string | null } =
      typeof raw === "string" ? { status: raw } : (raw ?? { status: "pending" });
    const traversedEdgeIds =
      state.status === "completed" ? firedEdgeIdsFor(n.template_node_id, state.decision ?? null, edgesWithIds) : null;
    return {
      id: `exec-${n.template_node_id}`,
      templateNodeId: n.template_node_id,
      status: state.status,
      result: null,
      decision: state.decision ?? null,
      podName: null,
      iteration: 0,
      startedAt: null,
      completedAt: null,
      errorMessage: null,
      graphVersion: 1,
      artifactRefs: "{}",
      label: n.label,
      loopGroup: null,
      reviewerType: null,
      traversedEdgeIds,
      requiredArtifacts: null,
      candidateBreakdown: null,
    };
  });

  // Fixture-only rule: a fired edge arrived; an edge whose source completed without firing it won't
  // come; every other edge is not yet. Production reads the states the orchestrator reports.
  const doneIds = new Set(nodeExecutions.filter((ne) => ne.status === "completed").map((ne) => ne.templateNodeId));
  const firedIds = new Set(nodeExecutions.flatMap((ne) => ne.traversedEdgeIds ?? []));
  const edgeStates: EdgeStateEntry[] = edgesWithIds.map((e) => {
    const state: EdgeState = firedIds.has(e.template_edge_id)
      ? "arrived"
      : doneIds.has(e.source_node_id)
        ? "wont_come"
        : "not_yet";
    return { templateEdgeId: e.template_edge_id, state };
  });

  return {
    id: `run-${name}`,
    graphTemplateId: `tpl-${name}`,
    templateName: name,
    name,
    status: "running",
    externalRunId: name,
    graphVersion: 1,
    graphSnapshot: snapshotWithIds,
    startedAt: ts,
    completedAt: null,
    createdAt: ts,
    nodeExecutions,
    pullRequests: [],
    promptText: null,
    task: null,
    autopilotId: null,
    storySpecVersion: null,
    artifactsExpiredAt: null,
    softwareProject: null,
    ...(snapshot.edges.every((e) => e.kind != null) ? { edgeStates } : {}),
  };
}

type FixtureNode = GraphSnapshot["nodes"][number];

/** The Supervisor and End as a template declares them. */
const SUPERVISOR: FixtureNode = {
  template_node_id: "supervisor",
  label: "supervisor",
  executor_type: "human",
  is_entrypoint: false,
  config_overrides: { routing_hub: true },
};
const END: FixtureNode = {
  template_node_id: "end",
  label: "end",
  executor_type: "human",
  is_entrypoint: false,
  config_overrides: { end: true },
};

/**
 * The edges a Supervisor implies, as the template writer stores them: every agent node escalates to
 * it and it re-routes to every node of work but End. Fixture-only; production never re-derives them.
 */
function hubEdges(nodes: FixtureNode[]): FixtureEdge[] {
  const work = nodes.filter((n) => n.config_overrides?.routing_hub !== true && n.config_overrides?.end !== true);
  return [
    ...work
      .filter((n) => n.executor_type === "ai" || n.executor_type === "both")
      .map((n): FixtureEdge => ({ source_node_id: n.template_node_id, target_node_id: "supervisor", condition: "escalate", kind: "escalate" })),
    ...work.map((n): FixtureEdge => ({
      source_node_id: "supervisor",
      target_node_id: n.template_node_id,
      condition: `route:${n.label}`,
      kind: "re_route",
    })),
  ];
}

/** The graph before edge kinds: no kinds, no Supervisor, no End. */
const FEATURE_DEVELOPMENT_LEGACY: FixtureSnapshot = {
  nodes: [
    { template_node_id: "draft_spec_and_plan",    label: "draft_spec_and_plan",    executor_type: "ai",    is_entrypoint: true  },
    { template_node_id: "spec_review",            label: "spec_review",            executor_type: "ai",    is_entrypoint: false },
    { template_node_id: "approve_spec_and_plan",  label: "approve_spec_and_plan",  executor_type: "human", is_entrypoint: false },
    { template_node_id: "implement",              label: "implement",              executor_type: "ai",    is_entrypoint: false },
    { template_node_id: "code_review",            label: "code_review",            executor_type: "ai",    is_entrypoint: false },
    { template_node_id: "review_escalation",      label: "review_escalation",      executor_type: "human", is_entrypoint: false },
    { template_node_id: "test",                   label: "test",                   executor_type: "ai",    is_entrypoint: false },
    { template_node_id: "final_approval",         label: "final_approval",         executor_type: "human", is_entrypoint: false },
  ],
  edges: [
    // Spec subgraph
    { source_node_id: "draft_spec_and_plan",   target_node_id: "spec_review",           condition: null },
    { source_node_id: "spec_review",           target_node_id: "approve_spec_and_plan", condition: "approved" },
    { source_node_id: "spec_review",           target_node_id: "approve_spec_and_plan", condition: "need_human_decision:alternative_proposal" },
    { source_node_id: "spec_review",           target_node_id: "approve_spec_and_plan", condition: "need_human_decision:review_conflict" },
    { source_node_id: "spec_review",           target_node_id: "approve_spec_and_plan", condition: "need_human_decision:uncertainty" },
    { source_node_id: "spec_review",           target_node_id: "spec_review",           condition: "revised" },
    { source_node_id: "approve_spec_and_plan", target_node_id: "implement",             condition: "approved" },
    { source_node_id: "approve_spec_and_plan", target_node_id: "spec_review",           condition: "rereview" },
    { source_node_id: "approve_spec_and_plan", target_node_id: "draft_spec_and_plan",   condition: "redraft" },
    // Impl subgraph
    { source_node_id: "implement",    target_node_id: "code_review",  condition: null },
    { source_node_id: "code_review",  target_node_id: "code_review",  condition: "revised" },
    { source_node_id: "code_review",  target_node_id: "test",         condition: "approved" },
    { source_node_id: "code_review",  target_node_id: "review_escalation", condition: "need_human_decision:review_conflict" },
    { source_node_id: "code_review",  target_node_id: "review_escalation", condition: "need_human_decision:uncertainty" },
    { source_node_id: "review_escalation", target_node_id: "test",        condition: "approved" },
    { source_node_id: "review_escalation", target_node_id: "code_review", condition: "rereview" },
    { source_node_id: "test",         target_node_id: "final_approval", condition: "passed" },
    { source_node_id: "test",         target_node_id: "implement",      condition: "failed" },
    { source_node_id: "final_approval", target_node_id: "code_review",   condition: "rereview" },
  ],
};

const FEATURE_DEVELOPMENT_NODES: FixtureNode[] = [
  { template_node_id: "draft_spec_and_plan",   label: "draft_spec_and_plan",   executor_type: "ai",     is_entrypoint: true  },
  { template_node_id: "spec_review",           label: "spec_review",           executor_type: "ai",     is_entrypoint: false },
  { template_node_id: "approve_spec_and_plan", label: "approve_spec_and_plan", executor_type: "human",  is_entrypoint: false },
  { template_node_id: "implement",             label: "implement",             executor_type: "ai",     is_entrypoint: false },
  { template_node_id: "code_review",           label: "code_review",           executor_type: "ai",     is_entrypoint: false },
  { template_node_id: "test",                  label: "test",                  executor_type: "script", is_entrypoint: false },
  { template_node_id: "final_approval",        label: "final_approval",        executor_type: "human",  is_entrypoint: false },
];

/** Feature Development as it is seeded today: declared kinds, a Supervisor, End on Final Approval's `approved`. */
const FEATURE_DEVELOPMENT: FixtureSnapshot = {
  nodes: [...FEATURE_DEVELOPMENT_NODES, SUPERVISOR, END],
  edges: [
    { source_node_id: "draft_spec_and_plan",   target_node_id: "spec_review",           condition: null,       kind: "forward" },
    { source_node_id: "spec_review",           target_node_id: "approve_spec_and_plan", condition: "approved", kind: "forward" },
    { source_node_id: "spec_review",           target_node_id: "spec_review",           condition: "revised",  kind: "send_back" },
    { source_node_id: "approve_spec_and_plan", target_node_id: "implement",             condition: "approved", kind: "forward" },
    { source_node_id: "approve_spec_and_plan", target_node_id: "spec_review",           condition: "rereview", kind: "send_back" },
    { source_node_id: "approve_spec_and_plan", target_node_id: "draft_spec_and_plan",   condition: "redraft",  kind: "send_back" },
    { source_node_id: "implement",             target_node_id: "code_review",           condition: null,       kind: "forward" },
    { source_node_id: "code_review",           target_node_id: "code_review",           condition: "revised",  kind: "send_back" },
    { source_node_id: "code_review",           target_node_id: "test",                  condition: "approved", kind: "forward" },
    { source_node_id: "test",                  target_node_id: "final_approval",        condition: "passed",   kind: "forward" },
    { source_node_id: "test",                  target_node_id: "implement",             condition: "failed",   kind: "send_back" },
    { source_node_id: "final_approval",        target_node_id: "code_review",           condition: "rereview", kind: "send_back" },
    { source_node_id: "final_approval",        target_node_id: "end",                   condition: "approved", kind: "end" },
    ...hubEdges(FEATURE_DEVELOPMENT_NODES),
  ],
};

const STORY_RUN_NODES: FixtureNode[] = [
  { template_node_id: "plan",           label: "plan",           executor_type: "ai",     is_entrypoint: true  },
  { template_node_id: "approve_plan",   label: "approve_plan",   executor_type: "human",  is_entrypoint: false },
  { template_node_id: "build",          label: "build",          executor_type: "ai",     is_entrypoint: false },
  { template_node_id: "review",         label: "review",         executor_type: "ai",     is_entrypoint: false },
  { template_node_id: "test",           label: "test",           executor_type: "script", is_entrypoint: false },
  { template_node_id: "final_approval", label: "final_approval", executor_type: "human",  is_entrypoint: false },
];

/** A Story run's graph: one chain with send-backs, End reachable from three nodes, and the Supervisor. */
const STORY_RUN: FixtureSnapshot = {
  nodes: [...STORY_RUN_NODES, SUPERVISOR, END],
  edges: [
    { source_node_id: "plan",           target_node_id: "approve_plan",   condition: "ready",    kind: "forward" },
    { source_node_id: "approve_plan",   target_node_id: "build",          condition: "approved", kind: "forward" },
    { source_node_id: "approve_plan",   target_node_id: "plan",           condition: "redraft",  kind: "send_back" },
    { source_node_id: "approve_plan",   target_node_id: "end",            condition: "blocked",  kind: "end" },
    { source_node_id: "build",          target_node_id: "review",         condition: "built",    kind: "forward" },
    { source_node_id: "build",          target_node_id: "plan",           condition: "replan",   kind: "send_back" },
    { source_node_id: "build",          target_node_id: "end",            condition: "blocked",  kind: "end" },
    { source_node_id: "review",         target_node_id: "test",           condition: "approved", kind: "forward" },
    { source_node_id: "review",         target_node_id: "review",         condition: "revised",  kind: "send_back" },
    { source_node_id: "review",         target_node_id: "plan",           condition: "replan",   kind: "send_back" },
    { source_node_id: "test",           target_node_id: "final_approval", condition: "passed",   kind: "forward" },
    { source_node_id: "test",           target_node_id: "build",          condition: "failed",   kind: "send_back" },
    { source_node_id: "final_approval", target_node_id: "end",            condition: "approved", kind: "end" },
    { source_node_id: "final_approval", target_node_id: "review",         condition: "rereview", kind: "send_back" },
    ...hubEdges(STORY_RUN_NODES),
  ],
};

const SPARSE_CHAIN: FixtureSnapshot = {
  nodes: [
    { template_node_id: "n1", label: "Step 1", executor_type: "ai", is_entrypoint: true  },
    { template_node_id: "n2", label: "Step 2", executor_type: "ai", is_entrypoint: false },
    { template_node_id: "n3", label: "Step 3", executor_type: "ai", is_entrypoint: false },
    { template_node_id: "n4", label: "Step 4", executor_type: "ai", is_entrypoint: false },
  ],
  edges: [
    { source_node_id: "n1", target_node_id: "n2", condition: null, kind: "forward" },
    { source_node_id: "n2", target_node_id: "n3", condition: null, kind: "forward" },
    { source_node_id: "n3", target_node_id: "n4", condition: null, kind: "forward" },
  ],
};

const DENSE_FANOUT: FixtureSnapshot = {
  nodes: [
    { template_node_id: "root", label: "Root", executor_type: "ai", is_entrypoint: true  },
    { template_node_id: "a",    label: "A",    executor_type: "ai", is_entrypoint: false },
    { template_node_id: "b",    label: "B",    executor_type: "ai", is_entrypoint: false },
    { template_node_id: "c",    label: "C",    executor_type: "ai", is_entrypoint: false },
    { template_node_id: "d",    label: "D",    executor_type: "ai", is_entrypoint: false },
    { template_node_id: "join", label: "Join", executor_type: "ai", is_entrypoint: false },
  ],
  edges: [
    { source_node_id: "root", target_node_id: "a", condition: "branch_a", kind: "forward" },
    { source_node_id: "root", target_node_id: "b", condition: "branch_b", kind: "forward" },
    { source_node_id: "root", target_node_id: "c", condition: "branch_c", kind: "forward" },
    { source_node_id: "root", target_node_id: "d", condition: "branch_d", kind: "forward" },
    { source_node_id: "a",    target_node_id: "join", condition: null, kind: "forward" },
    { source_node_id: "b",    target_node_id: "join", condition: null, kind: "forward" },
    { source_node_id: "c",    target_node_id: "join", condition: null, kind: "forward" },
    { source_node_id: "d",    target_node_id: "join", condition: null, kind: "forward" },
  ],
};

// Decisions reflect the path actually taken to reach awaiting_human on Final Approval:
// spec -> review -> implement -> code_review -> test -> final.
const FEATURE_DEVELOPMENT_STATES: Record<string, NodeState> = {
  draft_spec_and_plan: "completed",
  spec_review: { status: "completed", decision: "approved" },
  approve_spec_and_plan: { status: "completed", decision: "approved" },
  implement: { status: "completed", decision: null },
  code_review: { status: "completed", decision: "approved" },
  test: { status: "completed", decision: "passed" },
  final_approval: "awaiting_human",
};

export const DAG_FIXTURES = {
  feature_development: snapshotRun("feature_development", FEATURE_DEVELOPMENT, FEATURE_DEVELOPMENT_STATES),
  feature_development_legacy: snapshotRun("feature_development_legacy", FEATURE_DEVELOPMENT_LEGACY, {
    ...FEATURE_DEVELOPMENT_STATES,
    // Use need_human_decision:review_conflict so the escalation edge to
    // approve_spec_and_plan highlights correctly.
    spec_review: { status: "completed", decision: "need_human_decision:review_conflict" },
  }),
  // Review escalated, the Supervisor routed to build, build is running again.
  story_run: snapshotRun("story_run", STORY_RUN, {
    plan: { status: "completed", decision: "ready" },
    approve_plan: { status: "completed", decision: "approved" },
    build: "running",
    review: { status: "completed", decision: "escalate" },
    supervisor: { status: "completed", decision: "route:build" },
  }),
  sparse_chain: snapshotRun("sparse_chain", SPARSE_CHAIN, {}),
  dense_fanout: snapshotRun("dense_fanout", DENSE_FANOUT, {}),
} as const;

export type DagFixtureKey = keyof typeof DAG_FIXTURES;
