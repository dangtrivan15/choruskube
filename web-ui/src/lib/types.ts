export interface OrgRef {
  id: string;
  slug: string;
  displayName: string;
}

export interface UserInfoResponse {
  userId: string | null;
  activeOrg: OrgRef | null;
  memberships: OrgRef[];
  platformAdmin: boolean;
  onboardingCompleted: boolean;
  role: string | null;
}

export interface RunSummary {
  id: string;
  graphTemplateId: string;
  templateName: string;
  name: string | null;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  /** Set when the Autopilot started this run, null when a person did. */
  autopilotId: string | null;
  softwareProject: SoftwareProjectRef | null;
  /** The Story spec version an older per-Task run planned against; no run started now sets it. */
  storySpecVersion: number | null;
  /** Set when the run has a Story and no Task; absent from an older API pod. */
  story?: RunStorySummary | null;
}

export interface RunPullRequestResponse {
  id: string;
  workflowRunId: string;
  gitRepoId: string;
  nodeExecutionId: string | null;
  prUrl: string;
  prNumber: number | null;
  title: string | null;
  repoName: string | null;
  repoUrl: string;
  createdAt: string;
  state: "open" | "closed" | null;
  mergedAt: string | null;
}

export interface RunTaskSummary {
  id: string;
  title: string;
  status: "backlog" | "in_progress" | "done";
  softwareProject: SoftwareProjectRef | null;
  storyId: string | null;
  storyTitle: string | null;
  epicId: string | null;
  epicTitle: string | null;
}

export interface RunResponse {
  id: string;
  graphTemplateId: string;
  templateName: string;
  name: string | null;
  status: string;
  externalRunId: string;
  graphVersion: number;
  graphSnapshot: GraphSnapshot | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  nodeExecutions: NodeExecutionResponse[];
  pullRequests: RunPullRequestResponse[];
  promptText: string | null;
  task: RunTaskSummary | null;
  /** Set when the Autopilot started this run, null when a person did. */
  autopilotId: string | null;
  softwareProject: SoftwareProjectRef | null;
  /** The Story spec version an older per-Task run planned against; no run started now sets it. */
  storySpecVersion: number | null;
  /** When retention deleted this run's stored artifacts; `null` while they are still kept. */
  artifactsExpiredAt: string | null;
  /** Each template edge's derived state as the orchestrator last reported it; empty before any report. */
  edgeStates?: EdgeStateEntry[];
  /** Set when the run has a Story and no Task; `null` otherwise, or when that Story or its Epic is gone. */
  story?: RunStorySummary | null;
}

export type EdgeKind = "forward" | "send_back" | "escalate" | "re_route" | "end";
export type EdgeState = "arrived" | "wont_come" | "not_yet";
export interface EdgeStateEntry {
  templateEdgeId: string;
  state: EdgeState;
}

export type StoryTaskState = "planned" | "started" | "built" | "merged";

export interface StoryRunTaskBranch {
  repo: string;
  branch: string;
  sha: string;
}

/** One Task's row in a Story run's set. */
export interface StoryRunTaskResponse {
  taskId: string;
  title: string;
  state: StoryTaskState;
  branches: StoryRunTaskBranch[];
  note: string | null;
  updatedAt: string;
}

/** A Task approving a Story run's plan would delete. */
/** Work outside a Story that waits on a Task approving its plan deletes; the edge `dependencyId` goes with the Task. */
export interface StoryTaskWaiter {
  dependencyId: string;
  type: "task" | "story" | "epic";
  id: string;
  title: string;
  /** The Story a Task sits in, or the Epic a Story sits in; null for an Epic. */
  parentType: "story" | "epic" | null;
  parentId: string | null;
  parentTitle: string | null;
}

export interface StoryTaskDeletion {
  taskId: string;
  title: string;
  reason: string;
  /** Absent from an API that predates it, which then keeps every Task something outside waits on. */
  waiting?: StoryTaskWaiter[];
}

/** Unfinished work outside a Story that a Task, the Story or its Epic waits on; `taskId`/`title` are null when the Story or Epic waits. */
export interface StoryTaskBlocker {
  taskId: string | null;
  title: string | null;
  blockingType: "task" | "story" | "epic";
  blockingId: string;
  /** Null for an item deleted since it was read. */
  blockingTitle: string | null;
}

export interface RunStorySummary {
  id: string;
  title: string;
  epicId: string;
  epicTitle: string;
}

/** A Task's row in the live Story run whose set holds it. */
export interface TaskStoryRunRef {
  runId: string;
  state: StoryTaskState;
}

/** A Story's newest run of the Story Run template, any status. */
export interface StoryRunRef {
  id: string;
  status: string;
}

export interface GraphSnapshot {
  nodes: SnapshotNode[];
  edges: SnapshotEdge[];
}

export interface SnapshotNode {
  template_node_id: string;
  label: string;
  executor_type: "ai" | "human" | "both" | "script";
  is_entrypoint: boolean;
  prompt_template?: string;
  timeout_seconds?: number;
  config_overrides?: Record<string, unknown>;
  decision_options?: string[];
  effort?: string;
}

export interface SnapshotEdge {
  template_edge_id: string;
  source_node_id: string;
  target_node_id: string;
  condition: string | null;
  /** The edge's declared kind; `null` or absent on a template that declares none. */
  kind?: EdgeKind | null;
}

export interface ResolvedArtifactEntry {
  name: string;
  description: string | null;
  required: boolean;
}

export interface ResolvedArtifactGroup {
  nodeExecutionId: string | null;
  nodeLabel: string;
  artifacts: ResolvedArtifactEntry[];
}

export interface NodeExecutionResponse {
  id: string;
  templateNodeId: string;
  status: string;
  result: string | null;
  decision: string | null;
  podName: string | null;
  iteration: number;
  startedAt: string | null;
  completedAt: string | null;
  errorMessage: string | null;
  graphVersion: number;
  artifactRefs: string;
  label: string | null;
  loopGroup: string | null;
  reviewerType: string | null;
  /**
   * template_edge IDs the orchestrator fired when this execution completed.
   * `null` means "not yet evaluated" (still running, or row predates V55).
   * `[]` means "evaluated and fired none" (terminal node).
   * Source of truth for edge highlighting — the UI never re-derives this.
   */
  traversedEdgeIds: string[] | null;
  requiredArtifacts: ResolvedArtifactGroup[] | null;
  /**
   * The Roadmap Provisioner analyzer's structured Epic/Story/Task breakdown for this
   * node, if any (mirrors `PendingGateResponse.candidateBreakdown` — only populated
   * while the node is `awaiting_human`). Lets the Run Detail page's gate
   * surface (`HumanGatePanel` via `DetailPanel`) render the same editable breakdown
   * the Approvals dashboard does. A document (the roadmap
   * dependencies/priorities/milestones feature) — no longer a bare Epic array.
   */
  candidateBreakdown: RoadmapCandidatesDocument | null;
  /**
   * Why this run was escalated to the Supervisor, mirroring
   * `PendingGateResponse.escalation` (both now built by the api-server's shared
   * `EscalationContextResolver`). Populated only for the Supervisor's own
   * gate-status (`awaiting_human`) execution — `null` for every other
   * execution in the run, including ordinary gates. Optional in the type because
   * an older API pod during a rolling deploy may omit it.
   */
  escalation?: EscalationContext | null;
  /** Tasks approving this gate deletes; `null` unless it seeds a Story run's Task set. */
  storyTaskDeletions?: StoryTaskDeletion[] | null;
  /** What approving would leave waiting outside the Story; `null` exactly when `storyTaskDeletions` is. */
  storyTaskBlockers?: StoryTaskBlocker[] | null;
  /** Set when the gate's run has a Story and no Task; absent from an older API pod. */
  story?: RunStorySummary | null;
}

export interface ExecutionLogResponse {
  id: string;
  level: string;
  message: string;
  timestamp: string;
}

export interface ReviewHistoryResponse {
  id: string;
  loopGroup: string;
  iteration: number;
  reviewerType: string;
  decision: string;
  result: string | null;
  status: string | null;
  artifactRefs: string;
  nodeLabel: string | null;
  timestamp: string;
}

export interface ArtifactEntry {
  name: string;
  size: number;
  lastModified: string;
}

export interface InputSchemaField {
  name: string;
  label: string;
  type: string;
  required: boolean;
  default?: string;
}

export type ProvisioningStatus = "pending" | "provisioning" | "ready" | "failed";

export interface GitRepoResponse {
  id: string;
  url: string;
  defaultBranch: string;
  testCommand: string | null;
  agentImage: string | null;
  secrets: unknown[];
  enableDocker: boolean;
  dindImage: string | null;
  /** Kubernetes quantity (e.g. "1792Mi"); null = the deployment default. Sets the request only. */
  agentMemoryRequest: string | null;
  dindMemoryRequest: string | null;
  /** Chosen agent runtime name; null = the deployment default. */
  runtime: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OrgProvisioningStatusEvent {
  orgId: string;
  provisioningStatus: ProvisioningStatus;
  namespace: string | null;
}

export interface GraphTemplateResponse {
  id: string;
  graphId: string;
  version: number;
  name: string;
  description: string | null;
  inputSchema: InputSchemaField[];
  system: boolean;
  createdAt: string;
  updatedAt: string;
  /** Set when only a Story or a Task can start this template: why, and where to start it instead. */
  standaloneStartRefusal?: string | null;
}

export interface RunEvent {
  type:
    | "run_status_changed"
    | "node_status_changed"
    | "node_logs_updated"
    | "run_pull_request_created"
    | "run_artifacts_expired"
    | "edge_states_changed"
    | "story_tasks_changed";
  runId: string;
  nodeExecutionId: string | null;
  status: string | null;
}

export interface PendingGatePredecessorOutput {
  templateNodeId: string;
  label: string;
  result: string | null;
  artifactRefs: string;
  nodeExecutionId: string | null;
}

/**
 * A candidate Task within a `CandidateStoryProposal` — matches the backend
 * CandidateTaskProposal record. `title`/`description` are reviewer-editable.
 * `key` is an optional author-assigned, artifact-local identifier (part of
 * the roadmap dependencies/priorities/milestones feature) that a
 * `CandidateDependency` may reference; it is never persisted. `priority`
 * (free-text `High`/`Medium`/`Low`) is reviewer-editable via a
 * `PriorityBadge`/select pair, defaulting to Medium when blank/unrecognized —
 * same as Epic/Story priority. `existingId` turns this entry into an anchor to
 * an already-materialized Task (roadmap-extension proposals): display-only,
 * its other fields are ignored, and the server blanks `title` when the id
 * does not resolve inside the run's own project.
 */
export interface CandidateTaskProposal {
  title: string;
  description: string;
  key?: string | null;
  priority?: string | null;
  existingId?: string | null;
  /** Which of the run's repos a new Task targets (multi-repo projects); agent-authored, round-tripped untouched. */
  repoId?: string | null;
}

/**
 * A candidate Story within a `CandidateEpicProposal` — matches the backend
 * CandidateStoryProposal record. `title`/`description` are reviewer-editable;
 * `tasks` is capped at 8 entries server-side (mirrored as a soft UI limit).
 * `key`/`priority`/`existingId` mirror `CandidateTaskProposal`'s.
 */
export interface CandidateStoryProposal {
  title: string;
  description: string;
  tasks: CandidateTaskProposal[];
  key?: string | null;
  priority?: string | null;
  existingId?: string | null;
}

/**
 * A candidate Epic proposed by the Roadmap Provisioner's analyzer step — matches
 * the backend CandidateEpicProposal record, itself the shape of an entry in the
 * `roadmap_candidates.json` artifact. `title`/`description`/`motivation` and the
 * nested `stories` are reviewer-editable; `repos` is read-only decomposition
 * context (materialization silently drops it server-side — there is no
 * persisted destination for it). `stories` is capped at 8 entries server-side
 * (mirrored as a soft UI limit).
 *
 * `key` is an optional author-assigned, artifact-local identifier
 * that a `CandidateDependency` may reference; it is never persisted. `priority`
 * (free-text `High`/`Medium`/`Low`) IS persisted and is
 * reviewer-editable, unlike `repos`. `milestone` is an optional reference to a
 * `CandidateMilestone.key` — also reviewer-editable via a
 * select — resolving to the Milestone the materialized Epic is assigned to.
 * `existingId` turns this entry into an anchor to an already-materialized Epic
 * (roadmap-extension proposals): display-only, its other fields (besides `key`
 * and nested `stories`) are ignored, and the server blanks `title` when the id
 * does not resolve inside the run's own project.
 */
export interface CandidateEpicProposal {
  title: string;
  description: string;
  motivation: string;
  repos: string[] | null;
  priority: string | null;
  stories: CandidateStoryProposal[];
  key?: string | null;
  milestone?: string | null;
  existingId?: string | null;
}

/**
 * A candidate Milestone proposed by the Roadmap Provisioner analyzer (part
 * of the roadmap dependencies/priorities/milestones feature), or as edited by a
 * reviewer before approval — matches the backend `CandidateMilestone` record.
 * `key` is an optional author-assigned, artifact-local identifier that
 * `CandidateEpicProposal.milestone` references; it is never persisted itself —
 * the materializer resolves it to the Milestone actually created (or reused, via
 * find-or-create by name) and maps `key -> milestoneId`.
 */
export interface CandidateMilestone {
  key?: string | null;
  name: string;
  description: string | null;
  targetDate: string | null;
}

/**
 * A single candidate dependency edge: `blocking` blocks `blocked`.
 * Both values are candidate-local `key`s (never UUIDs — candidate items have no
 * database id until materialization) — matches the backend `CandidateDependency`
 * record. Read-only in the gate editor — edge editing happens
 * post-materialization in the roadmap graph UI.
 */
export interface CandidateDependency {
  blocking: string;
  blocked: string;
}

/**
 * The Roadmap Provisioner candidate artifact as a document,
 * replacing the former bare top-level array of `CandidateEpicProposal` —
 * matches the backend `RoadmapCandidatesDocument` record. Shared shape between
 * the gate editor's `candidateBreakdown` (from `PendingGateResponse`/
 * `NodeExecutionResponse`) and the reviewer's (possibly edited) submission
 * (`SignalRequest.editedCandidates`, sent via `useSignalNode`/
 * `useSignalFromDashboard`).
 */
export interface RoadmapCandidatesDocument {
  milestones: CandidateMilestone[];
  epics: CandidateEpicProposal[];
  dependencies: CandidateDependency[];
}

/**
 * `POST /roadmap/import` on a valid document: what it describes and, unless it was a dry run,
 * the Epics it created. An invalid document is a 400 `{ valid: false, errors }` instead.
 */
export interface RoadmapImportResponse {
  dryRun: boolean;
  milestones: number;
  newEpics: number;
  newStories: number;
  newTasks: number;
  existingItems: number;
  dependencies: number;
  createdEpicIds: string[];
}

/**
 * Why a Supervisor gate is open and who opened it, mirroring the api-server's
 * EscalationContext record (Jackson camelCase). `category` and `summary` are
 * parsed from the escalating node's `escalation.md` front matter server-side
 * and are `null` when it is absent or unparseable — see
 * `parseEscalationCategory` in `decisions.ts` for how the UI degrades that.
 */
export interface EscalationContext {
  escalatorLabel: string | null;
  escalatorExecId: string | null;
  escalatorLoopGroup: string | null;
  category: string | null;
  summary: string | null;
}

export interface PendingGateResponse {
  nodeExecutionId: string;
  runId: string;
  runStatus: string;
  runName: string;
  nodeLabel: string;
  iteration: number;
  timeoutSeconds: number | null;
  waitingSince: string | null;
  status: string;
  predecessorOutputs: PendingGatePredecessorOutput[];
  requiredArtifacts: ResolvedArtifactGroup[] | null;
  /**
   * Outgoing edge conditions from this gate's template node. Drives which decision
   * buttons render. Optional because an older API pod during rolling deploy may
   * omit it — callers must fall back (typically to ["approved", "rejected"]).
   */
  decisionOptions?: string[];
  /**
   * The Roadmap Provisioner analyzer's structured Epic/Story/Task breakdown, parsed
   * from the `roadmap_candidates.json` artifact. `null` means no breakdown is
   * available (missing/malformed artifact, or a gate from a template that doesn't
   * produce one) — callers should fall back to the existing markdown/artifact
   * rendering in that case. A document — no longer a bare Epic array.
   */
  candidateBreakdown: RoadmapCandidatesDocument | null;
  /**
   * Why this run was escalated to the Supervisor, or absent/`null` for an
   * ordinary gate — the Supervisor is entered by escalate edges, which carry
   * no predecessor output, so `predecessorOutputs` holds no context for it; this is the replacement.
   */
  escalation?: EscalationContext | null;
  /** Tasks approving this gate deletes; `null` unless it seeds a Story run's Task set. */
  storyTaskDeletions?: StoryTaskDeletion[] | null;
  /** What approving would leave waiting outside the Story; `null` exactly when `storyTaskDeletions` is. */
  storyTaskBlockers?: StoryTaskBlocker[] | null;
  /** Set when the gate's run has a Story and no Task; absent from an older API pod. */
  story?: RunStorySummary | null;
}

export interface PendingGateCountResponse {
  count: number;
}

/**
 * Lightweight git repo reference embedded in an EpicResponse/TaskResponse. The
 * {@code name} is derived from {@code url} by the server (there is no
 * {@code git_repo.name} column).
 */
export interface RepoRef {
  id: string;
  url: string;
  name: string;
}

/**
 * Lightweight reference to the SoftwareProject (GitRepo or RepoGroup) backing an
 * Epic (and, denormalized, its Tasks).
 */
export interface SoftwareProjectRef {
  id: string;
  type: SoftwareProjectType;
  name: string;
}

/**
 * Rollup completion figure derived from descendant Tasks — never
 * stored, recomputed on every read. Carried on both EpicResponse and StoryResponse.
 */
export interface WorkItemProgress {
  totalTasks: number;
  doneTasks: number;
  /**
   * Descendant Tasks that have left `backlog`. Distinct from `doneTasks`: "nothing has started"
   * and "nothing has finished" are different questions, and the delete affordance asks the first.
   */
  startedTasks: number;
}

/**
 * Roadmap board column an Epic sits in. The only statement the API makes about where the item
 * sits — completion is reported as `progress` counts, never a synthesized status (never "done" —
 * a rolled-out Epic can
 * still have in-progress descendant Tasks). See PATCH /epics/{id}/stage.
 */
export type EpicStage = "backlog" | "in_progress" | "rolled_out";

/**
 * Prioritization level for an Epic/Story — the lowercase string values the
 * backend {@code Priority} enum serializes as, matching every other status/enum
 * union in this file (raw wire strings, not display labels). Set once at create
 * time (defaulting to {@code "medium"} when omitted) and thereafter moved via
 * {@code PATCH /{id}/priority} only, mirroring how {@code stage} is edit-immutable
 * on the full PUT path. Display metadata (label/icon/accent/sort order) lives in
 * {@code @/lib/priorityMeta}.
 */
export type Priority = "low" | "medium" | "high";

export interface EpicResponse {
  id: string;
  title: string;
  description: string;
  motivation: string | null;
  stage: EpicStage;
  priority: Priority;
  /**
   * Optional calendar due-date, ISO-8601 (`"YYYY-MM-DD"`) — a day, not an instant, so it carries
   * no time-of-day/timezone component. `null` means "no target". Set/cleared via
   * {@code PATCH /epics/{id}/target-date} ({@link EpicTargetDateUpdateRequest}), mirroring how
   * `priority` is moved, not the full PUT.
   */
  targetDate: string | null;
  progress: WorkItemProgress;
  softwareProject: SoftwareProjectRef;
  repos: RepoRef[];
  createdAt: string;
  updatedAt: string;
  /**
   * How much of this Epic's work could be started right now: descendant Tasks that are still
   * `status === "backlog"` AND `readiness === "READY"` (roadmap "ready to start" filter) —
   * computed at read time, never stored. Populated on every EpicResponse, not just filtered ones.
   *
   * Tasks only — Stories and the Epic itself are containers, so this is directly comparable with
   * `progress.totalTasks` rather than counting a different tier. A fully finished Epic reports 0
   * even though nothing blocks it, and `?readiness=READY` excludes it.
   */
  readyItemCount: number;
  /**
   * The Epic's assigned Milestone (release grouping), or `null` if unassigned
   * (the "Group Epics under a named Milestone / Release" feature). Set/cleared via
   * `PATCH /epics/{id}/milestone` (`EpicMilestoneUpdateRequest`).
   */
  milestone: MilestoneRef | null;
}

export interface EpicStageUpdateRequest {
  stage: EpicStage;
}

/**
 * Create-only (POST) request body for an Epic — mirrors the backend split of
 * the old shared request into a create shape (carries {@code priority}) and an
 * edit shape ({@link EpicUpdateRequest}, which does not). {@code priority} is
 * optional here: an absent value defaults to {@code "medium"} server-side.
 */
export interface EpicRequest {
  title: string;
  description: string;
  motivation: string | null;
  softwareProjectId: string;
  priority?: Priority;
}

/**
 * Full PUT edit body for an Epic — the pre-existing editable fields only,
 * structurally omitting {@code priority} to mirror the backend
 * {@code EpicUpdateRequest}. Priority is not editable through the full PUT; it
 * is moved via {@code PATCH /epics/{id}/priority} ({@link EpicPriorityUpdateRequest})
 * instead, exactly like {@code stage}.
 */
export interface EpicUpdateRequest {
  title: string;
  description: string;
  motivation: string | null;
  softwareProjectId: string;
}

/** PATCH /epics/{id}/priority body — mirrors the backend EpicPriorityUpdateRequest. */
export interface EpicPriorityUpdateRequest {
  priority: Priority;
}

/**
 * PATCH /epics/{id}/target-date body — mirrors the backend EpicTargetDateUpdateRequest.
 * `targetDate: null` (or omitting the field) clears the date; a value sets it.
 */
export interface EpicTargetDateUpdateRequest {
  targetDate: string | null;
}

// --- Milestones ---

/**
 * Lightweight Milestone reference embedded in an `EpicResponse`/`TimelineEpicSummary` — mirrors
 * the backend `MilestoneRef` record. An Epic's `milestone` field is `null` when unassigned
 * (the "Group Epics under a named Milestone / Release" feature).
 */
export interface MilestoneRef {
  id: string;
  name: string;
}

/**
 * Task-count rollup bucketed by board lane, over every descendant Task of every Story of every
 * Epic tagged with a Milestone — matches the backend `MilestoneResponse.Progress` record.
 * `doneTasks + inProgressTasks + notStartedTasks === totalTasks` always holds.
 */
export interface MilestoneProgress {
  totalTasks: number;
  doneTasks: number;
  inProgressTasks: number;
  notStartedTasks: number;
}

/**
 * Matches the backend `MilestoneResponse` record. `epicCount`, `progress`, `atRisk` and
 * `atRiskItemCount` are all read-time aggregates computed from a batched Epic → Story → Task walk
 * (never persisted) — see `DefaultMilestoneService`'s batched `list()` computation for the
 * multi-Milestone case.
 *
 * `atRisk` is `true` iff this Milestone's own `targetDate` is strictly before today AND at least
 * one of its Epics is incomplete; a Milestone with no Epics or no `targetDate` is never at risk.
 * `atRiskItemCount` separately counts every individually at-risk Epic/Story under it (its own
 * `targetDate` overdue AND not done), regardless of the Milestone-level `atRisk` verdict — drill
 * down via `GET /milestones/{id}/at-risk-items` (`useMilestoneAtRiskItems`).
 */
export interface MilestoneResponse {
  id: string;
  name: string;
  description: string | null;
  softwareProjectId: string;
  targetDate: string | null;
  epicCount: number;
  progress: MilestoneProgress;
  atRisk: boolean;
  atRiskItemCount: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * One at-risk Epic or Story under a Milestone — its own `targetDate` strictly before today AND
 * its effective status not `done`. Matches the backend `AtRiskItem` record; `status` is the
 * item's `RollupCalculator#effectiveStatus` name at read time. Served by
 * `GET /milestones/{id}/at-risk-items` — see `MilestoneResponse.atRiskItemCount`.
 */
export interface AtRiskItem {
  id: string;
  tier: "EPIC" | "STORY";
  title: string;
  targetDate: string | null;
  status: string;
}

/** Matches the backend `MilestoneAtRiskItemsResponse` record — GET /milestones/{id}/at-risk-items. */
export interface MilestoneAtRiskItemsResponse {
  items: AtRiskItem[];
}

/** POST /milestones body — mirrors the backend `MilestoneRequest` record. */
export interface MilestoneRequest {
  name: string;
  description: string | null;
  softwareProjectId: string;
  targetDate: string | null;
}

/**
 * PUT /milestones/{id} body — mirrors the backend `MilestoneUpdateRequest` record (rename/edit).
 * Unlike `MilestoneRequest`, there is no `softwareProjectId` — a Milestone's project is fixed at
 * create time.
 */
export interface MilestoneUpdateRequest {
  name: string;
  description: string | null;
  targetDate: string | null;
}

/**
 * PATCH /epics/{id}/milestone body — mirrors the backend `EpicMilestoneUpdateRequest` record.
 * `milestoneId: null` clears the Epic's assignment.
 */
export interface EpicMilestoneUpdateRequest {
  milestoneId: string | null;
}

/**
 * Dependency-readiness signal for a Story/Task node, populated on the
 * Roadmap Graph View and the flat Story/Task list endpoints (`GET
 * .../stories`, `GET .../tasks`) — computed at read time by walking the full
 * chain of incoming "blocking" edges backward from the item, not just its
 * direct blocker(s); never persisted. `BLOCKED` if any item reachable that
 * way is not yet done, even when the direct blocker itself is done but
 * something further upstream in the chain is not. `null` on single-item
 * reads (create/get/update) — those have no reason to join dependency edges
 * just to return the one item just written.
 *
 * This is a statement about the item's *dependencies*, not about the item: a finished Task is
 * `READY` too, because nothing upstream of it is still open. "Ready to start" therefore always
 * means `READY` AND still in `backlog` — see `EpicResponse.readyItemCount`.
 */
export type Readiness = "READY" | "BLOCKED";

/**
 * Roadmap board column a Story sits in, mirroring {@code EpicStage} exactly — the only statement
 * the API makes about where the Story sits. See PATCH /stories/{id}/stage.
 */
export type StoryStage = "backlog" | "in_progress" | "rolled_out";

export interface StoryResponse {
  id: string;
  epicId: string;
  title: string;
  description: string;
  stage: StoryStage;
  priority: Priority;
  /** Optional calendar due-date, ISO-8601 (`"YYYY-MM-DD"`) — see `EpicResponse.targetDate`. */
  targetDate: string | null;
  readiness: Readiness | null;
  /**
   * How many of this Story's Tasks are ready: still `backlog` and unblocked. Use
   * this, not `readiness`, to ask "is there work to pick up here": a Story with no blockers stays
   * `READY` after all its Tasks have shipped, so `readiness === "READY"` alone would present a
   * finished Story as somewhere to start. Populated on exactly the paths `readiness` is, and
   * `null` on single-item reads.
   */
  readyTaskCount: number | null;
  progress: WorkItemProgress;
  createdAt: string;
  updatedAt: string;
  /** The approved spec's current version; `null` until the Story's first run records its plan. */
  specVersion: number | null;
  /** A spec exists AND a run of the Story is open on it. */
  specUnderRevision: boolean;
  /**
   * The Story's open run, if any, a completed one included while its approved plan is still to be
   * recorded. With `specVersion == null` it is the Story's first run; with a version, a later one
   * (`specUnderRevision`).
   */
  openDesignRunId: string | null;
  /** The Story's newest Story Run, any status; `null` when it has none. */
  latestRun?: StoryRunRef | null;
}

/** `GET /stories/{id}/spec` and `GET /stories/{id}/spec/versions/{v}`. */
export interface StorySpecResponse {
  storyId: string;
  version: number;
  content: string;
  approvedAt: string;
  /** The run whose approved plan or spec this version records; `null` if it was recorded without one. */
  runId: string | null;
}

/** One row of `GET /stories/{id}/spec/versions`. */
export interface StorySpecVersionSummary {
  version: number;
  approvedAt: string;
  runId: string | null;
}

export interface StoryStageUpdateRequest {
  stage: StoryStage;
}

/**
 * Create-only (POST) request body for a Story — mirrors the backend split.
 * {@code priority} is optional; an absent value defaults to {@code "medium"}
 * server-side.
 */
export interface StoryRequest {
  title: string;
  description: string;
  priority?: Priority;
}

/**
 * Full PUT edit body for a Story — the pre-existing editable fields only,
 * structurally omitting {@code priority} to mirror the backend
 * {@code StoryUpdateRequest}. Priority is moved via {@code PATCH
 * /stories/{id}/priority} ({@link StoryPriorityUpdateRequest}) instead.
 */
export interface StoryUpdateRequest {
  title: string;
  description: string;
}

/** PATCH /stories/{id}/priority body — mirrors the backend StoryPriorityUpdateRequest. */
export interface StoryPriorityUpdateRequest {
  priority: Priority;
}

/**
 * PATCH /stories/{id}/target-date body — mirrors the backend StoryTargetDateUpdateRequest.
 * `targetDate: null` (or omitting the field) clears the date; a value sets it.
 */
export interface StoryTargetDateUpdateRequest {
  targetDate: string | null;
}

export interface TaskResponse {
  id: string;
  storyId: string;
  title: string;
  description: string;
  status: "backlog" | "in_progress" | "done";
  softwareProject: SoftwareProjectRef;
  repos: RepoRef[];
  latestRunId: string | null;
  latestRunStatus: string | null;
  readiness: Readiness | null;
  /** Most recent runs, newest first, capped — see `totalRunCount` for the true count. */
  recentRuns: RunSummary[];
  totalRunCount: number;
  createdAt: string;
  updatedAt: string;
  /**
   * Prioritization level (the roadmap dependencies/priorities/milestones
   * feature) — mirrors `EpicResponse.priority`/`StoryResponse.priority`. Never null; a
   * Task with no explicit priority reads back `"medium"`. Unlike Epic/Story there is no
   * `PATCH /tasks/{id}/priority` yet — set only at create time.
   */
  priority: Priority;
  /** The Task's row in the live Story run whose set holds it; `null` when no such run exists. */
  storyRun?: TaskStoryRunRef | null;
}

/**
 * Request body for a Task: the create-only (POST) shape, and also reused as-is for the full PUT
 * edit (`PUT /tasks/{id}`) since Task has no separate `*UpdateRequest` type like Epic/Story.
 * `priority` is optional on create (an absent value defaults to `"medium"` server-side, mirroring
 * `EpicRequest`/`StoryRequest`); on the PUT edit path it must be omitted entirely — the backend
 * update path never reads it, so sending a value would silently fail to persist.
 */
export interface TaskRequest {
  title: string;
  description: string;
  priority?: Priority;
}

/**
 * Matches the backend TaskStatusUpdateRequest record — body for the
 * validated-transition write `PATCH /api/v1/tasks/{id}/status`. `runId`/`note`
 * are optional: `runId` is the workflow run this outcome is being reported
 * for (must match the Task's most recent linked run when present); `note` is
 * a free-text outcome note recorded on the audit trail. There is no
 * `WorkItemStatus` TypeScript alias — that name is a Java enum on the backend
 * only; the frontend uses the same inline `"backlog" | "in_progress" |
 * "done"` literal union as `TaskResponse.status` everywhere it appears.
 */
export interface TaskStatusUpdateRequest {
  status: "backlog" | "in_progress" | "done";
  runId?: string;
  note?: string;
}

/**
 * Body for `POST /tasks/{id}/delivery-check`: close a Task whose work landed through pull requests
 * made outside ChorusKube. The server starts a Delivery check run that verifies each pull request
 * is merged into its repository's default branch; the Task becomes `done` only once that run
 * completes. Answers with the Task (`in_progress`, `latestRunId` = the check run).
 */
export interface TaskDeliveryCheckRequest {
  pullRequestUrls: string[];
  note: string;
}

// --- Roadmap Graph View ---

/**
 * Matches the backend BlockableItemType enum — the three work-item kinds
 * that can participate in a blocking dependency edge. An Epic is a candidate
 * in its own right (it can block, or be blocked by, a Story/Task — including
 * one inside its own tree, or across Epics via `ExternalBlockerRef`), even
 * though it never carries a `readiness` field itself: `Readiness` is only
 * ever computed for the Story/Task endpoints of an edge, never for an Epic.
 */
export type BlockableItemType = "epic" | "story" | "task";

/**
 * Matches the backend DependencyEdgeResponse record — a "blocking" dependency
 * edge with both endpoints inside the requested Epic's Story/Task tree.
 */
export interface DependencyEdgeResponse {
  id: string;
  blockingItemType: BlockableItemType;
  blockingItemId: string;
  blockedItemType: BlockableItemType;
  blockedItemId: string;
  createdAt: string;
}

/**
 * Matches the backend ExternalBlockerRef record — a reference to a Story/Task
 * OUTSIDE the requested Epic that participates in a dependency edge touching
 * this Epic's tree (e.g. a Task in another Epic that blocks one of this
 * Epic's Tasks). Carries enough context for the UI to render "blocked by a
 * Task in another Epic" without a follow-up lookup, plus which in-Epic item
 * (`internalItemId`) the connection touches and in which direction
 * (`direction`) — needed to render the edge as a real graph edge with a
 * source and a target, not just a sidebar mention.
 */
export interface ExternalBlockerRef {
  itemType: BlockableItemType;
  itemId: string;
  title: string;
  epicId: string;
  epicTitle: string;
  /**
   * The external item's role relative to the in-Epic item it connects to.
   * `BLOCKING` = the external item blocks the in-Epic item. `BLOCKED` = the
   * external item is blocked by the in-Epic item. Jackson's default enum
   * serialization (name-as-string) is the sync point with the backend
   * `BlockerDirection` enum — these string values must match verbatim.
   */
  direction: "BLOCKING" | "BLOCKED";
  /** The id of the specific in-Epic Story/Task this external blocker connects to. */
  internalItemId: string;
}

/**
 * Matches the backend RoadmapGraphSnapshot record — the full graph view of an
 * Epic's Story/Task tree plus its "blocking" dependency edges. Backing
 * GET /api/v1/epics/{epicId}/graph.
 */
export interface RoadmapGraphSnapshot {
  epic: EpicResponse;
  stories: StoryResponse[];
  tasks: TaskResponse[];
  dependencies: DependencyEdgeResponse[];
  externalBlockers: ExternalBlockerRef[];
}

// --- Roadmap Timeline View ---

/**
 * Matches the backend TimelineStorySummary record — one Story plotted on the Roadmap Timeline
 * View, nested under its owning `TimelineEpicSummary`. `stage` mirrors `StoryResponse.stage`
 * (the persisted board column), not the computed `status` rollup — Timeline has no `status`
 * field of its own since it never joins dependency edges or Task rollups. `readiness` and
 * `stalled` are the "blocked or stalled work" risk signals (visually flagged on the Timeline):
 * `readiness` reuses the exact same per-Epic dependency computation as the Roadmap Graph View
 * (`BLOCKED` iff an unfinished dependency blocks this Story); `stalled` is a separate,
 * Timeline-only signal — `true` iff `stage === "in_progress"` and `updatedAt` is more than 14
 * days in the past. The two are independent: a Story can be blocked without being stalled, or
 * stalled without being blocked.
 */
export interface TimelineStorySummary {
  id: string;
  epicId: string;
  title: string;
  stage: StoryStage;
  priority: Priority;
  createdAt: string;
  updatedAt: string;
  readiness: Readiness;
  stalled: boolean;
}

/**
 * Matches the backend TimelineEpicSummary record — one Epic lane on the Roadmap Timeline View,
 * carrying its own Stories ordered ascending by `createdAt`. An Epic with no Stories is still
 * included, with `stories: []`. `stalled` is the same 14-day in-progress-staleness signal as
 * `TimelineStorySummary.stalled`, computed from this Epic's own `stage`/`updatedAt` — it does
 * NOT aggregate its Stories' `stalled` flags (see `deriveEpicRisk` in `@/lib/timelineRisk` for
 * that UI-layer aggregation). There is no Epic-level `readiness` field: readiness is a
 * dependency-graph concept and Epics do not participate in the Story/Task dependency graph.
 */
export interface TimelineEpicSummary {
  id: string;
  title: string;
  stage: EpicStage;
  priority: Priority;
  createdAt: string;
  updatedAt: string;
  stories: TimelineStorySummary[];
  stalled: boolean;
  /** The Epic's assigned Milestone, or `null` if unassigned — see `EpicResponse.milestone`. */
  milestone: MilestoneRef | null;
}

/**
 * Matches the backend RoadmapTimelineResponse record — the full org roadmap for the Timeline
 * View: every scoped Epic (with its Stories nested), unpaginated. Backs
 * GET /api/v1/roadmap/timeline.
 */
export interface RoadmapTimelineResponse {
  epics: TimelineEpicSummary[];
}

/** Matches the backend CreateDependencyRequest record — POST /api/v1/dependencies body. */
export interface CreateDependencyRequest {
  blockingItemType: BlockableItemType;
  blockingItemId: string;
  blockedItemType: BlockableItemType;
  blockedItemId: string;
}

/**
 * Matches the backend EpicDependencyResponse record — one edge with the Epic
 * itself as an endpoint (GET /api/v1/epics/{id}/dependencies). `itemType`,
 * `itemId` and `title` describe the other endpoint; `epicId`/`epicTitle` its
 * owning Epic (the item itself when it is an Epic).
 */
export interface EpicDependencyResponse {
  edgeId: string;
  /**
   * The requested Epic's OWN role: `BLOCKED` = the other item blocks it. The
   * reverse subject of `ExternalBlockerRef.direction`, which names the outside
   * item's role.
   */
  direction: "BLOCKING" | "BLOCKED";
  itemType: BlockableItemType;
  itemId: string;
  title: string;
  epicId: string;
  epicTitle: string;
}

/**
 * Matches the backend BlockingChainNode record — one node in a blocking-chain
 * tree: an item that (transitively) blocks its parent, plus its own upstream
 * blockers, recursively.
 */
export interface BlockingChainNode {
  itemType: BlockableItemType;
  itemId: string;
  title: string;
  status: "backlog" | "in_progress" | "done";
  blockedBy: BlockingChainNode[];
}

/**
 * Matches the backend BlockingChainResponse record — the full blocking-chain
 * view for one Story/Task, rooted at the requested item. `truncated` is true
 * when the server-side walk hit its node/depth cap, meaning the tree may omit
 * some real blockers.
 */
export interface BlockingChainResponse {
  itemType: BlockableItemType;
  itemId: string;
  title: string;
  status: "backlog" | "in_progress" | "done";
  readiness: Readiness;
  blockedBy: BlockingChainNode[];
  truncated: boolean;
}

// --- WebSocket Events ---

/**
 * Matches the backend RoadmapItemEvent record.
 * - `itemType` is `"epic_changed"` / `"story_changed"` / `"task_changed"` for a
 *   lifecycle change on that item, `"run_status_changed"` for the bridge event
 *   published when any run reaches a terminal status (`itemId` is
 *   `null` in that case — see RunEventPublisher.publishRunStatusChanged), or
 *   `"dependency_changed"` for a blocking-dependency edge create/delete (Roadmap
 *   Graph View) — in that case `itemId` is the `work_item_dependency` row's own
 *   id, not either endpoint's id. `"milestone_changed"` is reserved for a future
 *   Milestone-typed realtime event (the "Group Epics under a named
 *   Milestone / Release" feature) — nothing publishes it today; Milestone
 *   rename/delete propagates only via client-side query invalidation plus the
 *   existing Epic-list refetch, and assigning an Epic already emits
 *   `"epic_changed"`. `"task_story_run_changed"`: a Task's row in a Story run changed;
 *   `status` is the new `StoryTaskState`, or `"removed"` when the row left the set.
 * - `status` is the item's new `work_item_status` (`backlog`/`in_progress`/`done`),
 *   `"deleted"` on delete, the run's terminal status for the bridge event, or
 *   `"created"`/`"deleted"` for a dependency-changed event.
 */
export interface RoadmapItemEvent {
  itemType:
    | "epic_changed"
    | "story_changed"
    | "task_changed"
    | "run_status_changed"
    | "dependency_changed"
    | "milestone_changed"
    | "task_story_run_changed";
  itemId: string | null;
  status: string;
}

/** Union of all WebSocket event types that arrive via STOMP.
 *
 * Note: /topic/pending-gates also receives RunEvent objects,
 * so there is no separate PendingGateEvent type.
 */
export type WebSocketEvent = RunEvent | RoadmapItemEvent;

// --- Activity Feed ---

export interface ActivityFeedEntry {
  id: string;
  timestamp: number;
  message: string;
  variant: "info" | "success" | "warning" | "error";
  /** Optional link target for navigating to the relevant page */
  actionUrl?: string;
}

// --- Pagination & Sorting ---

export interface PageResponse<T> {
  content: T[];
  totalElements: number;
  totalPages: number;
  size: number;
  number: number;
  first: boolean;
  last: boolean;
  empty: boolean;
}

export interface SortParam {
  field: string;
  direction: "asc" | "desc";
}

export interface PaginationParams {
  page?: number;
  size?: number;
  sort?: SortParam | null;
}

// --- Analytics ---

export interface AnalyticsOverviewResponse {
  totalRuns: number;
  completedRuns: number;
  failedRuns: number;
  successRate: number;
  avgDurationSeconds: number | null;
  p50DurationSeconds: number | null;
  p95DurationSeconds: number | null;
}

export interface RunTrendPoint {
  date: string;
  total: number;
  completed: number;
  failed: number;
}

export interface RunTrendResponse {
  points: RunTrendPoint[];
}

export interface TemplateAnalytics {
  templateName: string;
  runCount: number;
  completedCount: number;
  failedCount: number;
  successRate: number;
}

export interface TemplateAnalyticsResponse {
  templates: TemplateAnalytics[];
}

export interface NodeAnalytics {
  label: string;
  executionCount: number;
  completedCount: number;
  failedCount: number;
  successRate: number;
}

export interface NodeAnalyticsResponse {
  nodes: NodeAnalytics[];
}

export interface BottleneckNode {
  label: string;
  avgDurationSeconds: number;
  p50DurationSeconds: number;
  p95DurationSeconds: number;
  sampleSize: number;
}

export interface BottleneckResponse {
  bottlenecks: BottleneckNode[];
}

export interface RoadmapStatusCount {
  status: string;
  count: number;
}

export interface RoadmapStatusCountsResponse {
  total: number;
  statuses: RoadmapStatusCount[];
}

export interface RoadmapThroughputPoint {
  date: string;
  count: number;
}

export interface RoadmapThroughputResponse {
  points: RoadmapThroughputPoint[];
}

// --- Quota & Usage ---

export interface UsageMetric {
  current: number;
  limit: number;
}

export interface MonthlyUsageMetric {
  current: number;
  limit: number;
  periodStart: string;
}

export interface K8sAggregateUsage {
  totalCpuAllocated: string;
  maxCpuPerOrg: string;
  totalMemoryAllocated: string;
  maxMemoryPerOrg: string;
  enforced: boolean;
}

export interface UsageSummaryResponse {
  organizationId: string;
  concurrentRuns: UsageMetric;
  repos: UsageMetric;
  monthlyRuns: MonthlyUsageMetric;
  monthlyNodeExecutions: MonthlyUsageMetric;
  k8sAggregate?: K8sAggregateUsage;
}

export interface QuotaExceededResponse {
  error: string;
  quotaType: string;
  current: number;
  limit: number;
  message: string;
}

// --- Organization Management ---

export interface OrganizationSummaryResponse {
  id: string;
  slug: string;
  displayName: string;
  memberCount: number;
  repoCount: number;
  activeRunCount: number;
  namespace: string | null;
  provisioningStatus: ProvisioningStatus;
  createdAt: string;
}

export interface OrganizationDetailResponse {
  id: string;
  slug: string;
  displayName: string;
  tier: string;
  description: string | null;
  quotaConfig: Record<string, unknown> | null;
  memberCount: number;
  repoCount: number;
  activeRunCount: number;
  namespace: string | null;
  provisioningStatus: ProvisioningStatus;
  createdAt: string;
  updatedAt: string;
}

export type OrgRole = "viewer" | "operator" | "org-admin";

export interface OrganizationMemberResponse {
  id: string;
  email: string | null;
  displayName: string | null;
  role: OrgRole | null;
  createdAt: string;
}

export interface OrganizationStatsResponse {
  organizationId: string;
  totalRuns: number;
  completedRuns: number;
  failedRuns: number;
  activeRuns: number;
  totalRepos: number;
  totalMembers: number;
  monthlyRuns: number;
  monthlyNodeExecutions: number;
  periodStart: string;
}

// --- Audit Events ---

export interface AuditEventResponse {
  id: string;
  organizationId: string;
  actorId: string | null;
  actorEmail: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
}

// --- Organization Invitations ---

export interface InvitationResponse {
  id: string;
  organizationId: string;
  email: string;
  role: string;
  status: "pending" | "accepted" | "expired" | "revoked";
  invitedByEmail: string | null;
  token: string | null;
  expiresAt: string;
  acceptedAt: string | null;
  createdAt: string;
}

export interface InvitationPreviewResponse {
  id: string;
  organizationName: string;
  email: string;
  status: "pending" | "accepted" | "expired" | "revoked";
  expiresAt: string;
}

export interface CreateInvitationRequest {
  email: string;
  role: string;
}

export interface OrganizationCreateRequest {
  slug: string;
  displayName: string;
  description?: string;
  inviteEmail?: string;
}

// POST /organizations returns the new org alongside the initial invitation (if any), so the
// admin UI can render the shareable deep-link right after create. `initialInvitation` is null
// when the request didn't include `inviteEmail`, or when the best-effort invite creation
// failed on the backend — the org is still created in either case.
export interface OrganizationCreateResponse {
  organization: OrganizationDetailResponse;
  initialInvitation: InvitationResponse | null;
}

export interface OrganizationSetupRequest {
  displayName: string;
  description?: string;
}

// --- Software Projects (GitRepo + RepoGroup hierarchy) ---

export type SoftwareProjectType = "git_repo" | "repo_group";

export interface RuntimeRequirements {
  agentImage: string | null;
  enableDocker: boolean;
  dindImage?: string | null;
  agentMemoryRequest?: string | null;
  dindMemoryRequest?: string | null;
}

export interface SoftwareProject {
  id: string;
  name: string;
  type: SoftwareProjectType;
  agentImage: string | null;
  description: string | null;
  runtimeRequirements: RuntimeRequirements;
  runtime: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RepoGroupMember {
  gitRepoId: string;
  name: string;
  position: number;
}

export interface RepoDependency {
  repoId: string;
  dependsOnRepoIds: string[];
}

export interface RepoGroupTestScopeRequest {
  affectedOnly: boolean;
  dependencies: RepoDependency[];
}

export interface RepoGroup {
  id: string;
  name: string;
  agentImage: string | null;
  enableDocker?: boolean;
  dindImage?: string | null;
  agentMemoryRequest?: string | null;
  dindMemoryRequest?: string | null;
  description: string | null;
  runtimeRequirements: RuntimeRequirements;
  members: RepoGroupMember[];
  testAffectedOnly: boolean;
  dependencies: RepoDependency[];
  runtime?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RepoGroupRequest {
  name: string;
  agentImage?: string | null;
  enableDocker?: boolean;
  dindImage?: string;
  agentMemoryRequest?: string | null;
  dindMemoryRequest?: string | null;
  description?: string | null;
  runtime?: string | null;
  memberRepoIds: string[];
}

export interface AgentRuntimesResponse {
  defaultRuntime: string;
  runtimes: { name: string; modelVendor: string; capabilities: string[] }[];
}

// --- GitHub Credential ---

export type CredentialHealthStatus = "VALID" | "EXPIRED" | "INSUFFICIENT_PERMISSIONS" | "UNREACHABLE";

// Who provisions and rotates a credential. Orthogonal to credentialType (the auth flavor).
//   "platform" — seeded from deployment config by a multi-tenant deployment; org-admin endpoints reject edits.
//   "org"      — saved by an org admin via the Admin UI.
export type CredentialManagedBy = "platform" | "org";

export interface OrgGitHubCredentialResponse {
  id: string;
  organizationId: string;
  credentialType: string;
  managedBy: CredentialManagedBy;
  tokenHint: string;
  createdAt: string;
  updatedAt: string;
  healthStatus?: CredentialHealthStatus | null;
  lastCheckedAt?: string | null;
  healthDetail?: string | null;
}

export interface ActiveRunsConflictResponse {
  message: string;
  activeRunCount: number;
}

export interface CredentialHealthResponse {
  status: CredentialHealthStatus;
  lastCheckedAt: string;
  detail: string;
  requiredScopes: string[] | null;
  remediationUrl: string | null;
}

export interface CheckRepoReachabilityResponse {
  reachable: boolean;
  detail: string;
}

export interface AttachmentRefsResponse {
  attachmentRefs: string; // JSON string, e.g. "{\"file.pdf\":\"org/runs/.../file.pdf\"}"
}

/** `POST /runs/{id}/nodes/{exec}/signal` response. */
export interface SignalResponse {
  outcome: "signaled" | "finalizing";
}

/** A gate approval: being finalized, held for a re-check, consumed or voided. */
export interface GateStampResponse {
  id: string;
  gateTemplateNodeId: string;
  gateLabel: string;
  status: "pending" | "finalizing" | "consumed" | "voided";
  recheckRounds: number;
  maxRecheckRounds: number;
  voidReason: string | null;
  supersededByReviewer: boolean;
  /** The gate execution that was awaiting a decision when this stamp was voided, if any. */
  parkedNodeExecutionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StagingRefsResponse {
  stagingRefs: string; // JSON string, e.g. "{\"doc.txt\":\"org/staging/uuid/doc.txt\"}"
}

// --- Docs ---

export interface DocsIndexEntry {
  slug: string;
  title: string;
  order: number;
  description?: string;
}

export interface DocsPageResponse {
  slug: string;
  title: string;
  content: string;
}

export interface OrgAiCredentialResponse {
  id: string;
  organizationId: string;
  managedBy: CredentialManagedBy;
  tokenHint: string;
  healthStatus?: CredentialHealthStatus | null;
  lastCheckedAt?: string | null;
  healthDetail?: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * One item in an Autopilot status list. `kind: "story"` is a Story rather than a Task: it has no
 * `taskId`, and `storyId` names the Story.
 */
export interface AutopilotTaskRef {
  taskId: string | null;
  title: string;
  runId: string | null;
  status: string;
  storyId: string | null;
  /** The Story's Epic — the Story route needs it. `null` only when the Story could not be read. */
  epicId: string | null;
  kind: "task" | "story";
}

export interface AutopilotStatus {
  engaged: boolean;
  maxParallel: number;
  /**
   * The ceiling on runs parked on a human (`awaiting_human` + `paused`) that the tick's start
   * loop stops against; `0` means unlimited. Optional so a build running against an older API
   * (which never sends this field) still satisfies this type — read sites must default with
   * `?? 0`.
   */
  maxAwaitingHuman?: number;
  inFlight: number;
  slots: number;
  /**
   * How many runs currently count against `maxAwaitingHuman` — scope-wide occupancy, not the
   * (possibly narrower) `awaitingYou` list below. Optional for the same older-API reason as
   * `maxAwaitingHuman`.
   */
  awaitingHuman?: number;
  nextUp: AutopilotTaskRef[];
  whyIdle: string[];
  awaitingYou: AutopilotTaskRef[];
  needsAttention: AutopilotTaskRef[];
  /**
   * Tasks left `in_progress` by a finished run. The Autopilot only ever starts `backlog` Tasks,
   * so one of these stays put until a human acts on it — and blocks everything beneath it.
   */
  heldTasks: AutopilotTaskRef[];
  consecutiveFailures: number;
  disengagedReason: string | null;
  lastTickAt: string | null;
}

/**
 * PATCH /autopilot body. Both fields are optional and independent — a null/omitted field leaves
 * that ceiling unchanged, mirroring the backend's `AutopilotUpdateRequest` partial-update
 * contract.
 */
export interface AutopilotUpdateRequest {
  maxParallel?: number;
  maxAwaitingHuman?: number;
}
