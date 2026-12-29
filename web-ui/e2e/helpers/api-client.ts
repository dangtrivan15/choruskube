/**
 * TestApiClient — REST client for E2E test orchestration.
 *
 * Used for test data setup and verification. The web UI itself is tested
 * through Playwright browser interactions; this client drives the backend
 * directly for speed.
 *
 * When auth is enabled, obtains a token via the direct access grant
 * (Resource Owner Password Credentials flow) using the E2E test user.
 */

import { createRequire } from "node:module";
import type {
  RepoRef,
  SoftwareProjectRef,
  MilestoneRef,
  Readiness,
  AutopilotStatus,
  DocsIndexEntry,
  EpicDependencyResponse,
  ExecutionLogResponse,
  GateStampResponse,
  StorySpecResponse,
} from "../../src/lib/types";

// E2e-mode defaults (2xxxx range). Local-mode runs on 1xxxx — override via
// API_URL / AUTH_URL env vars if pointing Playwright at the local stack.
const DEFAULT_API_URL = "http://localhost:28080";
const DEFAULT_AUTH_URL = "http://localhost:28081";
// Every status a run still counts as live in: a live story run on a Story holds its Epic.
const LIVE_RUN_STATUSES = ["pending", "running", "awaiting_human", "paused", "awaiting_retry"];

// Monotonic within-process counter. On top of the per-worker namespacing below,
// this guarantees that two `uniqueName` calls made back-to-back from the *same*
// worker (e.g. a spec that creates several named resources) still never collide.
let uniqueNameCounter = 0;

const nodeRequire = createRequire(import.meta.url);

/**
 * Resolves the current Playwright worker's `parallelIndex` via
 * `test.info()`. `@playwright/test` is loaded lazily (via `require`, not a
 * static import) so that this module can be imported — and `uniqueName` unit
 * tested with explicit indices — under Vitest without pulling in
 * `@playwright/test`'s own runtime at module-evaluation time.
 */
function currentParallelIndex(): number {
  const { test } = nodeRequire("@playwright/test") as typeof import("@playwright/test");
  return test.info().parallelIndex;
}

/**
 * Derives a name that's unique across concurrent Playwright workers, for specs
 * that create a named resource (Run/Epic/Task title, GitRepo, RepoGroup, ...)
 * and later locate it in the UI via `getByText` or similar.
 *
 * All workers run against one shared backend stack, so a static literal — or
 * one suffixed only by a timestamp — can be matched by a sibling worker's
 * lookup. Playwright's own `test.info().parallelIndex` separates the workers;
 * the trailing timestamp + counter separates repeated calls within one worker.
 *
 * `parallelIndex` is overridable so this function can be unit tested with a
 * simulated worker index outside of a running Playwright test, where
 * `test.info()` is unavailable — production callers should omit it and let it
 * default.
 */
export function uniqueName(
  prefix: string,
  parallelIndex: number = currentParallelIndex(),
): string {
  const suffix = `${Date.now().toString(36)}${(uniqueNameCounter++).toString(36)}`;
  return `${prefix}-w${parallelIndex}-${suffix}`;
}

export interface NodeDefinition {
  id: string;
  name: string;
  executorType: string;
  image: string;
  timeoutSeconds: number;
}

export interface GraphTemplate {
  id: string;
  graphId: string;
  version: number;
  name: string;
  description: string | null;
  system: boolean;
  standaloneStartRefusal: string | null;
}

export interface WorkflowRun {
  id: string;
  graphTemplateId: string;
  templateName: string;
  name: string | null;
  status: string;
  nodeExecutions: NodeExecution[];
  // The backend's RunResponse carries this as a JSON-encoded string column (jsonb, not a nested
  // object) — JSON.parse it to read a name → run-scoped-key entry.
  inputArtifactRefs?: string;
  // The graph as it stood when the run started; edges carry the snake_case keys the orchestrator reads.
  graphSnapshot?: {
    edges: { template_edge_id: string; condition: string | null; kind: string | null }[];
  };
  // Where each declared edge stands: arrived, wont_come or not_yet. Empty until the run reports any.
  edgeStates: { templateEdgeId: string; state: "arrived" | "wont_come" | "not_yet" }[];
  // Set when the Autopilot started the run.
  autopilotId?: string | null;
  // Set on a Story's own run (a story_id and no task_id); null on every other run.
  story?: { id: string; title: string; epicId: string; epicTitle: string } | null;
}

/**
 * A reviewer's decision on a gate. `clickKey` names one click and is resent unchanged with every retry
 * of it, as the web UI does: on a gate decided by Workflow Update, a resend gets the first answer.
 */
export interface SignalBody {
  decision: string;
  feedback?: string;
  attachmentRefs?: string;
  clickKey?: string;
}

/** What the e2e stack's api-server shows of how a gate was decided. */
export interface GateDecisionTrace {
  /** The gate's Workflow Update intake marker as JSON text; null on a gate decided by signal. */
  decisionIntake: string | null;
  /** The claims recorded on the gate, oldest first. */
  claimIds: string[];
  /** The gate's accepted `human-decision` Updates in its workflow's history, oldest first. */
  acceptedUpdateIds: string[];
  /** How many `human-decision-<gate>` signals its workflow's history holds. */
  decisionSignals: number;
}

export interface NodeExecution {
  id: string;
  templateNodeId: string;
  status: string;
  result: string | null;
  decision: string | null;
  iteration: number;
  label: string | null;
  errorMessage: string | null;
  // The Tasks approving this awaiting Approve Plan gate would delete; null on every other node.
  storyTaskDeletions?: StoryTaskDeletion[] | null;
}

/** A Task an Approve Plan gate would delete, with the work outside its Story that waits on it. */
export interface StoryTaskDeletion {
  taskId: string;
  title: string;
  reason: string;
  waiting: {
    dependencyId: string;
    type: string;
    id: string;
    title: string;
    parentType: string | null;
    parentId: string | null;
    parentTitle: string | null;
  }[];
}

/** One Task of a Story run's set, with its state in that run — the backend's StoryRunTaskResponse. */
export interface StoryRunTask {
  taskId: string;
  title: string;
  state: "planned" | "started" | "built" | "merged";
  branches: { repo: string; branch: string; sha: string }[];
  note: string | null;
  updatedAt: string;
}

export interface GitRepo {
  id: string;
  url: string;
  defaultBranch: string;
  runtime?: string | null;
}

export interface Epic {
  id: string;
  title: string;
  description: string;
  motivation: string | null;
  status: string;
  priority: string;
  targetDate: string | null;
  progress: { totalTasks: number; doneTasks: number };
  softwareProject: SoftwareProjectRef;
  // Single source of truth for the shape — avoids drift with the production type.
  repos: RepoRef[];
  // The Epic's assigned Milestone, or null if unassigned — see EpicResponse.milestone.
  milestone: MilestoneRef | null;
}

/** Matches the backend MilestoneResponse record — see src/lib/types.ts's MilestoneResponse. */
export interface Milestone {
  id: string;
  name: string;
  description: string | null;
  softwareProjectId: string;
  targetDate: string | null;
  epicCount: number;
}

export interface Story {
  id: string;
  epicId: string;
  title: string;
  description: string;
  status: string;
  stage: "backlog" | "in_progress" | "rolled_out";
  priority: string;
  targetDate: string | null;
  progress: { totalTasks: number; doneTasks: number };
  specVersion: number | null;
  specUnderRevision: boolean;
  openDesignRunId: string | null;
  // The Story's newest run of the Story Run template, any status; null before its first.
  latestRun: { id: string; status: string } | null;
}

export interface Task {
  id: string;
  storyId: string;
  title: string;
  description: string;
  status: string;
  softwareProject: SoftwareProjectRef;
  repos: RepoRef[];
  latestRunId: string | null;
  latestRunStatus: string | null;
  // Only populated by listTasks() (GET /stories/{storyId}/tasks) — see TaskResponse's own
  // doc comment on the backend. Single-item reads (get/create/start/...) leave this null.
  readiness: Readiness | null;
  /** The Task's row in the live story run holding it; null or absent when none does. */
  storyRun?: { runId: string; state: string } | null;
}

export interface PageResponse<T> {
  content: T[];
  totalElements: number;
  totalPages: number;
  number: number;
}

export interface RepoGroupSummary {
  id: string;
  name: string;
  members: { gitRepoId: string; name: string; position: number }[];
}

// Roadmap Graph View (Part 2) — mirrors the backend DTOs 1:1; see
// src/lib/types.ts for the production-code equivalents.
export interface DependencyEdge {
  id: string;
  blockingItemType: string;
  blockingItemId: string;
  blockedItemType: string;
  blockedItemId: string;
  createdAt: string;
}

export interface ExternalBlocker {
  itemType: string;
  itemId: string;
  title: string;
  epicId: string;
  epicTitle: string;
}

export interface RoadmapGraphSnapshot {
  epic: Epic;
  stories: Story[];
  tasks: Task[];
  dependencies: DependencyEdge[];
  externalBlockers: ExternalBlocker[];
}

export class TestApiClient {
  private readonly baseUrl: string;
  private readonly authUrl: string;
  private token: string | null = null;

  constructor(baseUrl?: string, authUrl?: string) {
    this.baseUrl = baseUrl ?? process.env.E2E_API_URL ?? DEFAULT_API_URL;
    this.authUrl = authUrl ?? process.env.E2E_AUTH_URL ?? DEFAULT_AUTH_URL;
  }

  // ── Auth ─────────────────────────────────────────────────────────

  private async ensureToken(): Promise<void> {
    if (this.token) return;

    try {
      const res = await fetch(
        `${this.authUrl}/realms/choruskube/protocol/openid-connect/token`,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "password",
            client_id: "choruskube-ui",
            username: "admin",
            password: "admin",
          }),
        },
      );
      if (res.ok) {
        const data = await res.json();
        this.token = data.access_token;
        return;
      }
    } catch {
      // OIDC provider not available — fall back to no-auth
    }
  }

  private async authHeaders(): Promise<Record<string, string>> {
    await this.ensureToken();
    if (this.token) {
      return { Authorization: `Bearer ${this.token}` };
    }
    return {};
  }

  // ── HTTP primitives ──────────────────────────────────────────────

  private async get<T>(path: string): Promise<T> {
    const headers = await this.authHeaders();
    const res = await fetch(`${this.baseUrl}${path}`, { headers });
    if (!res.ok) {
      throw new Error(`GET ${path} → ${res.status}: ${await res.text()}`);
    }
    return res.json() as Promise<T>;
  }

  private async post<T>(path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = await this.authHeaders();
    if (body) headers["Content-Type"] = "application/json";
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      throw new Error(`POST ${path} → ${res.status}: ${await res.text()}`);
    }
    const text = await res.text();
    return text ? (JSON.parse(text) as T) : (undefined as T);
  }

  private async put<T>(path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = await this.authHeaders();
    if (body) headers["Content-Type"] = "application/json";
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: "PUT",
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      throw new Error(`PUT ${path} → ${res.status}: ${await res.text()}`);
    }
    const text = await res.text();
    return text ? (JSON.parse(text) as T) : (undefined as T);
  }

  private async patch<T>(path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = await this.authHeaders();
    if (body) headers["Content-Type"] = "application/json";
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: "PATCH",
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      throw new Error(`PATCH ${path} → ${res.status}: ${await res.text()}`);
    }
    const text = await res.text();
    return text ? (JSON.parse(text) as T) : (undefined as T);
  }

  private async delete(path: string): Promise<void> {
    const headers = await this.authHeaders();
    const res = await fetch(`${this.baseUrl}${path}`, { method: "DELETE", headers });
    if (!res.ok && res.status !== 404) {
      throw new Error(`DELETE ${path} → ${res.status}: ${await res.text()}`);
    }
  }

  // ── Health ───────────────────────────────────────────────────────

  async waitForHealthy(timeoutMs = 30_000): Promise<void> {
    const healthy = await pollUntil(
      async () => {
        try {
          const res = await fetch(`${this.baseUrl}/actuator/health`);
          return res.ok ? true : undefined;
        } catch {
          // Server not yet up — retry
          return undefined;
        }
      },
      timeoutMs,
      1000,
    );
    if (healthy) return;
    throw new Error(`API server not healthy after ${timeoutMs}ms`);
  }

  // ── Templates ────────────────────────────────────────────────────

  async listTemplates(latestOnly = true): Promise<PageResponse<GraphTemplate>> {
    return this.get(`/api/v1/graph-templates?size=100&latestOnly=${latestOnly}`);
  }

  async getTemplate(id: string): Promise<GraphTemplate> {
    return this.get(`/api/v1/graph-templates/${id}`);
  }

  async getTemplateByName(name: string): Promise<GraphTemplate> {
    const page = await this.listTemplates();
    const match = page.content.find((t) => t.name === name);
    if (!match) {
      const available = page.content.map((t) => t.name).join(", ") || "<none>";
      throw new Error(
        `E2E template "${name}" was not seeded by E2eTestDataSeeder. ` +
          `Available templates: ${available}. ` +
          `Check api-server/core/src/main/java/com/choruskube/core/config/e2e/E2eTestDataSeeder.java.`,
      );
    }
    return match;
  }

  // ── Docs ─────────────────────────────────────────────────────────

  async listDocs(): Promise<DocsIndexEntry[]> {
    return this.get("/api/v1/docs");
  }

  // ── Git Repos ────────────────────────────────────────────────────

  async listGitRepos(): Promise<PageResponse<GitRepo>> {
    return this.get("/api/v1/git-repos?size=100");
  }

  /**
   * Note: `GitRepoRequest` (backend DTO) has no `name` field — a repo's
   * display name is always derived server-side from its URL
   * (`RepoNameUtil.deriveOwnerRepoName`, see `GitRepoService`). `url` is the
   * only required field; give each E2E-created repo a `uniqueName`-derived
   * URL so its derived display name is worker-unique too.
   */
  async createGitRepo(body: {
    url: string;
    defaultBranch?: string | null;
    testCommand?: string | null;
    agentImage?: string | null;
    secrets?: string | null;
    enableDocker?: boolean | null;
  }): Promise<GitRepo> {
    return this.post("/api/v1/git-repos", {
      url: body.url,
      defaultBranch: body.defaultBranch ?? null,
      testCommand: body.testCommand ?? null,
      agentImage: body.agentImage ?? null,
      secrets: body.secrets ?? null,
      enableDocker: body.enableDocker ?? null,
    });
  }

  async getGitRepo(id: string): Promise<GitRepo> {
    return this.get(`/api/v1/git-repos/${id}`);
  }

  async deleteGitRepo(id: string): Promise<void> {
    return this.delete(`/api/v1/git-repos/${id}`);
  }

  // ── Runs ─────────────────────────────────────────────────────────

  // `size=100` (matching the other list* methods) plus an optional server-side
  // `name` filter (RunController/RunService both support it) — without both,
  // this defaults to the backend's page size of 20 sorted by createdAt DESC,
  // so a poll for a specific just-created run can be pushed off page 1 by
  // concurrent runs other Playwright workers create in parallel and never
  // find it before the poll times out.
  async listRuns(status?: string, name?: string): Promise<PageResponse<WorkflowRun>> {
    const params = new URLSearchParams({ size: "100" });
    if (status) params.set("status", status);
    if (name) params.set("name", name);
    return this.get(`/api/v1/runs?${params.toString()}`);
  }

  async getRun(id: string): Promise<WorkflowRun> {
    return this.get(`/api/v1/runs/${id}`);
  }

  /** The run's Task set, each Task with its state in the run; `[]` for a run without one. */
  async listStoryTasks(runId: string): Promise<StoryRunTask[]> {
    return this.get(`/api/v1/runs/${runId}/story-tasks`);
  }

  async getGateStamps(runId: string): Promise<GateStampResponse[]> {
    return this.get(`/api/v1/runs/${runId}/gate-stamps`);
  }

  async startRun(body: {
    graphTemplateId: string;
    inputs?: Record<string, string>;
    name?: string;
    inputAttachmentRefs?: string;
  }): Promise<WorkflowRun> {
    return this.post("/api/v1/runs", body);
  }

  /**
   * Like {@link startRun}, but returns the raw status and body instead of throwing on a non-2xx
   * — for asserting a refusal's status code and fixed message.
   */
  async startRunRaw(body: {
    graphTemplateId: string;
    inputs?: Record<string, string>;
    name?: string;
    inputAttachmentRefs?: string;
  }): Promise<{ status: number; body: string }> {
    const headers: Record<string, string> = await this.authHeaders();
    headers["Content-Type"] = "application/json";
    const res = await fetch(`${this.baseUrl}/api/v1/runs`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.text() };
  }

  /** How a gate of runId was decided; served only by the e2e stack's api-server. */
  async getGateDecisionTrace(runId: string, nodeExecId: string): Promise<GateDecisionTrace> {
    return this.get(`/api/v1/e2e/runs/${runId}/gates/${nodeExecId}/decision`);
  }

  /**
   * Makes the e2e stack's api-server halt its JVM once the next claim of the gate's decision has
   * committed, before the claim's reply leaves it. The process stays down until it is started again.
   */
  async haltApiServerAfterClaim(runId: string, nodeExecId: string): Promise<void> {
    return this.post(`/api/v1/e2e/runs/${runId}/gates/${nodeExecId}/halt-after-claim`);
  }

  async cancelRun(id: string): Promise<void> {
    return this.post(`/api/v1/runs/${id}/cancel`);
  }

  /**
   * Pauses a run in place (mirrors the Run Monitor's Pause action). Unlike cancel, this does
   * not set the run's status synchronously — it signals the orchestrator's DAG-executor
   * workflow, which stamps `status: "paused"` (and any currently-running node the same way)
   * as soon as it next reaches a decision point, ordinarily within a couple of seconds. Pair
   * with `waitForRunStatus(id, ["paused"], ...)`.
   */
  async pauseRun(id: string): Promise<void> {
    return this.post(`/api/v1/runs/${id}/pause`);
  }

  async signalNode(
    runId: string,
    nodeExecId: string,
    body: SignalBody,
  ): Promise<void> {
    return this.post(`/api/v1/runs/${runId}/nodes/${nodeExecId}/signal`, body);
  }

  /**
   * Like {@link signalNode}, but returns the raw status and body instead of throwing on a
   * non-2xx — for asserting a refusal's status code and fixed message.
   */
  async signalNodeRaw(
    runId: string,
    nodeExecId: string,
    body: SignalBody,
  ): Promise<{ status: number; body: string }> {
    const headers: Record<string, string> = await this.authHeaders();
    headers["Content-Type"] = "application/json";
    const res = await fetch(`${this.baseUrl}/api/v1/runs/${runId}/nodes/${nodeExecId}/signal`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.text() };
  }

  /**
   * Posts files to the run-start staging endpoint as multipart, as the Run Start Dialog does
   * before it starts a run with the returned refs.
   */
  async uploadStagingAttachments(
    files: { name: string; content: string }[],
  ): Promise<{ stagingRefs: string }> {
    const path = "/api/v1/attachments/temp";
    const headers = await this.authHeaders();
    const form = new FormData();
    for (const file of files) {
      form.append("files", new Blob([file.content]), file.name);
    }
    const res = await fetch(`${this.baseUrl}${path}`, { method: "POST", headers, body: form });
    if (!res.ok) {
      throw new Error(`POST ${path} → ${res.status}: ${await res.text()}`);
    }
    return res.json() as Promise<{ stagingRefs: string }>;
  }

  /** Posts files to a gate as multipart, as the web UI does before it signals with the refs. */
  async uploadGateAttachments(
    runId: string,
    nodeExecId: string,
    files: { name: string; content: string }[],
  ): Promise<{ attachmentRefs: string }> {
    const path = `/api/v1/runs/${runId}/nodes/${nodeExecId}/attachments`;
    const headers = await this.authHeaders();
    const form = new FormData();
    for (const file of files) {
      form.append("files", new Blob([file.content]), file.name);
    }
    const res = await fetch(`${this.baseUrl}${path}`, { method: "POST", headers, body: form });
    if (!res.ok) {
      throw new Error(`POST ${path} → ${res.status}: ${await res.text()}`);
    }
    return res.json() as Promise<{ attachmentRefs: string }>;
  }

  /** One of a node execution's output files, as text; `name` is its path under the node's out/. */
  async getArtifactText(runId: string, nodeExecId: string, name: string): Promise<string> {
    const path = `/api/v1/runs/${runId}/node-executions/${nodeExecId}/artifacts/${name
      .split("/")
      .map(encodeURIComponent)
      .join("/")}`;
    const res = await fetch(`${this.baseUrl}${path}`, { headers: await this.authHeaders() });
    if (!res.ok) {
      throw new Error(`GET ${path} → ${res.status}: ${await res.text()}`);
    }
    return res.text();
  }

  /** A node execution's accumulated log entries, oldest first. */
  async getNodeLogs(runId: string, nodeExecId: string): Promise<ExecutionLogResponse[]> {
    return this.get(`/api/v1/runs/${runId}/nodes/${nodeExecId}/logs`);
  }

  /**
   * Runs one real retention pass over this run as if its retention period had elapsed; on
   * return its stored artifacts are deleted and `artifactsExpiredAt` is recorded. Throws on
   * the 409 the server answers for a run still open, or one retention must skip.
   * The route exists only under the api-server's `e2e` Spring profile.
   */
  async expireRunArtifacts(runId: string): Promise<void> {
    return this.post(`/api/v1/e2e/runs/${runId}/expire-artifacts`);
  }

  // ── Epics / Stories / Tasks ────────────────────────────────────────

  async listEpics(): Promise<PageResponse<Epic>> {
    return this.get("/api/v1/epics?size=100");
  }

  /**
   * The Epics targeting `softwareProjectId`, newest first.
   *
   * Any spec asserting over *counts* of Epics must go through here rather than
   * {@link listEpics}: the unscoped list is org-wide, so on a shared stack a
   * concurrent create or delete from another worker moves it — breaking
   * `toBe(equal)` in one direction and `toBeGreaterThan` in the other. Pair it
   * with the worker-scoped `workerRepo` fixture and the window closes, since a
   * worker runs one test at a time.
   *
   * `GET /api/v1/epics` takes no project filter, so this narrows client-side
   * over the `size=100` page. That page is `createdAt DESC`, so it favours the
   * rows a running test just produced.
   */
  async listEpicsForProject(softwareProjectId: string): Promise<Epic[]> {
    const page = await this.listEpics();
    return page.content.filter((e) => e.softwareProject?.id === softwareProjectId);
  }

  async createEpic(body: {
    title: string;
    description: string;
    motivation?: string | null;
    softwareProjectId: string;
    priority?: string;
  }): Promise<Epic> {
    return this.post("/api/v1/epics", {
      title: body.title,
      description: body.description,
      motivation: body.motivation ?? null,
      softwareProjectId: body.softwareProjectId,
      // Omit when unset so the server applies its "medium" default.
      ...(body.priority ? { priority: body.priority } : {}),
    });
  }

  /**
   * Cleanup. An Autopilot tick from another spec can start a story run on one of the Epic's Stories, and
   * the server refuses to delete an Epic a live story run holds: on that refusal alone, the Epic's live
   * story runs are cancelled and the delete is tried once more.
   */
  async deleteEpic(id: string): Promise<void> {
    try {
      return await this.delete(`/api/v1/epics/${id}`);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("a live story run holds")) throw error;
    }
    for (const story of await this.listStories(id)) {
      const run = story.latestRun;
      if (run && LIVE_RUN_STATUSES.includes(run.status)) {
        await this.cancelRun(run.id).catch((error: unknown) => {
          // Finished since it was read: the delete below no longer meets it.
          if (!(error instanceof Error) || !/→ 400: .*Cannot cancel a run that is already/.test(error.message)) {
            throw error;
          }
        });
      }
    }
    return this.delete(`/api/v1/epics/${id}`);
  }

  /** Re-prioritize an Epic via PATCH /epics/{id}/priority (mirrors useUpdateEpicPriority). */
  async setEpicPriority(id: string, priority: string): Promise<Epic> {
    return this.patch(`/api/v1/epics/${id}/priority`, { priority });
  }

  /**
   * Set or clear (via `null`) an Epic's target date via PATCH /epics/{id}/target-date
   * (mirrors useUpdateEpicTargetDate).
   */
  async setEpicTargetDate(id: string, targetDate: string | null): Promise<Epic> {
    return this.patch(`/api/v1/epics/${id}/target-date`, { targetDate });
  }

  /**
   * Assign or clear (via `null`) an Epic's Milestone via PATCH /epics/{id}/milestone
   * (mirrors useAssignEpicMilestone, part of the "Group Epics under a named
   * Milestone / Release" feature).
   */
  async assignEpicToMilestone(epicId: string, milestoneId: string | null): Promise<Epic> {
    return this.patch(`/api/v1/epics/${epicId}/milestone`, { milestoneId });
  }

  async listStories(epicId: string): Promise<Story[]> {
    return this.get(`/api/v1/epics/${epicId}/stories`);
  }

  async createStory(
    epicId: string,
    body: { title: string; description: string; priority?: string },
  ): Promise<Story> {
    return this.post(`/api/v1/epics/${epicId}/stories`, {
      title: body.title,
      description: body.description,
      ...(body.priority ? { priority: body.priority } : {}),
    });
  }

  /** Re-prioritize a Story via PATCH /stories/{id}/priority (mirrors useUpdateStoryPriority). */
  async setStoryPriority(id: string, priority: string): Promise<Story> {
    return this.patch(`/api/v1/stories/${id}/priority`, { priority });
  }

  /**
   * Full-replace edit of a Story's title/description via PUT /stories/{id} (mirrors
   * useUpdateStory). Rejects with a 409 once any descendant Task has left `backlog`.
   */
  async updateStory(id: string, body: { title: string; description: string }): Promise<Story> {
    return this.put(`/api/v1/stories/${id}`, body);
  }

  /**
   * Set or clear (via `null`) a Story's target date via PATCH /stories/{id}/target-date
   * (mirrors useUpdateStoryTargetDate).
   */
  async setStoryTargetDate(id: string, targetDate: string | null): Promise<Story> {
    return this.patch(`/api/v1/stories/${id}/target-date`, { targetDate });
  }

  async getStory(id: string): Promise<Story> {
    return this.get(`/api/v1/stories/${id}`);
  }

  async listTasks(storyId: string): Promise<Task[]> {
    return this.get(`/api/v1/stories/${storyId}/tasks`);
  }

  async createTask(
    storyId: string,
    body: { title: string; description: string },
  ): Promise<Task> {
    return this.post(`/api/v1/stories/${storyId}/tasks`, body);
  }

  /**
   * Full-replace edit of a Task's title/description via PUT /tasks/{id} (mirrors
   * useUpdateTask). Rejects with a 409 once the Task has left `backlog`. No `priority`
   * key: the update path never persists it (priority is fixed at create time).
   */
  async updateTask(id: string, body: { title: string; description: string }): Promise<Task> {
    return this.put(`/api/v1/tasks/${id}`, body);
  }

  async getTask(id: string): Promise<Task> {
    return this.get(`/api/v1/tasks/${id}`);
  }

  /**
   * Closes a Task as delivered elsewhere (mirrors useCloseTaskAsDelivered): starts its Delivery
   * check run and returns the Task, `in_progress` with that run as `latestRunId`. The Task turns
   * `done` only once the run verifies every pull request merged — pair with `waitForTaskStatus`.
   */
  async closeTaskAsDelivered(id: string, pullRequestUrls: string[], note: string): Promise<Task> {
    return this.post(`/api/v1/tasks/${id}/delivery-check`, { pullRequestUrls, note });
  }

  // ── Story runs ───────────────────────────────────────────────────

  /**
   * Starts a Story run on the Story: E2eTestDataSeeder's mock copy of Story Run, which plans, builds
   * and reviews the Story's Tasks with mock-agent.sh. Its nodes clone the Story's project, so build
   * the Story on `cloneableProject`.
   */
  async startStoryRun(storyId: string): Promise<WorkflowRun> {
    return this.post(`/api/v1/stories/${storyId}/run`);
  }

  /** The Story's current approved spec, or `null` before its first approval (the endpoint's 404). */
  async getStorySpec(storyId: string): Promise<StorySpecResponse | null> {
    const path = `/api/v1/stories/${storyId}/spec`;
    const res = await fetch(`${this.baseUrl}${path}`, { headers: await this.authHeaders() });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`GET ${path} → ${res.status}: ${await res.text()}`);
    }
    return res.json() as Promise<StorySpecResponse>;
  }

  /**
   * Starts the Story's run, approves its plan, and returns the run once it waits at final approval:
   * every Task of the run is then built and reviewed, `in_progress`. Joins the Story's open run when
   * starting is refused, as an Autopilot tick from another spec may have started one first. The
   * default budgets are what a cold runner needs for a plan gate and a build.
   */
  async runStoryToFinalApproval(
    storyId: string,
    { planGateMs = 180_000, finalGateMs = 300_000 }: { planGateMs?: number; finalGateMs?: number } = {},
  ): Promise<WorkflowRun> {
    let runId: string;
    try {
      runId = (await this.startStoryRun(storyId)).id;
    } catch (e) {
      const open = (await this.getStory(storyId)).latestRun;
      if (!open || RUN_ENDED.includes(open.status)) throw e;
      runId = open.id;
    }
    const plan = await this.waitForGate(runId, "approve_plan", planGateMs);
    await this.signalNode(runId, plan.id, { decision: "approved" });
    await this.waitForGate(runId, "final_approval", finalGateMs);
    return this.getRun(runId);
  }

  /** Approves a story run's final approval and waits for the run to complete. */
  async finishStoryRun(runId: string): Promise<void> {
    const gate = await this.waitForGate(runId, "final_approval");
    await this.signalNode(runId, gate.id, { decision: "approved" });
    await this.waitForRunStatus(runId, ["completed"], RUN_STEP_TIMEOUT_MS);
  }

  /**
   * Polls until the Story's spec is at `version` or later. A completed story run's plan is recorded
   * by the server's reconciler (every second in e2e), not by the approval itself.
   */
  async waitForStorySpecVersion(
    storyId: string,
    version: number,
    timeoutMs = 60_000,
    pollIntervalMs = 2_000,
  ): Promise<StorySpecResponse> {
    const spec = await pollUntil(
      async () => {
        const current = await this.getStorySpec(storyId);
        return current && current.version >= version ? current : undefined;
      },
      timeoutMs,
      pollIntervalMs,
    );
    if (spec) return spec;
    throw new Error(`Story ${storyId}'s spec did not reach v${version} within ${timeoutMs}ms`);
  }

  // ── Roadmap Graph View (Part 2) ────────────────────────────────────

  async getGraph(epicId: string): Promise<RoadmapGraphSnapshot> {
    return this.get(`/api/v1/epics/${epicId}/graph`);
  }

  async createDependency(body: {
    blockingItemType: string;
    blockingItemId: string;
    blockedItemType: string;
    blockedItemId: string;
  }): Promise<DependencyEdge> {
    return this.post("/api/v1/dependencies", body);
  }

  async deleteDependency(id: string): Promise<void> {
    return this.delete(`/api/v1/dependencies/${id}`);
  }

  /** Edges with the Epic itself as an endpoint, from that Epic's side (mirrors useEpicDependencies). */
  async listEpicDependencies(epicId: string): Promise<EpicDependencyResponse[]> {
    return this.get(`/api/v1/epics/${epicId}/dependencies`);
  }

  // ── Milestones ───────────────────────────────────────────────────

  /**
   * Lists Milestones, optionally scoped to a single software project (mirrors
   * `useMilestones`). Used by E2E specs to verify creation/rename via the UI and to
   * clean up after tests run.
   */
  async listMilestones(softwareProjectId?: string): Promise<PageResponse<Milestone>> {
    const params = new URLSearchParams({ size: "100" });
    if (softwareProjectId) params.set("softwareProjectId", softwareProjectId);
    return this.get(`/api/v1/milestones?${params.toString()}`);
  }

  async createMilestone(body: {
    name: string;
    description?: string | null;
    softwareProjectId: string;
    targetDate?: string | null;
  }): Promise<Milestone> {
    return this.post("/api/v1/milestones", {
      name: body.name,
      description: body.description ?? null,
      softwareProjectId: body.softwareProjectId,
      targetDate: body.targetDate ?? null,
    });
  }

  async updateMilestone(
    id: string,
    body: { name: string; description?: string | null; targetDate?: string | null },
  ): Promise<Milestone> {
    return this.put(`/api/v1/milestones/${id}`, {
      name: body.name,
      description: body.description ?? null,
      targetDate: body.targetDate ?? null,
    });
  }

  async deleteMilestone(id: string): Promise<void> {
    return this.delete(`/api/v1/milestones/${id}`);
  }

  // ── Repo Groups ──────────────────────────────────────────────────

  /**
   * Lists every RepoGroup in the active org. Used by E2E specs to
   * verify creation via the UI and to clean up after tests run.
   */
  async listRepoGroups(): Promise<RepoGroupSummary[]> {
    return this.get("/api/v1/repo-groups");
  }

  async createRepoGroup(body: {
    name: string;
    agentImage?: string | null;
    description?: string | null;
    memberRepoIds: string[];
  }): Promise<RepoGroupSummary> {
    return this.post("/api/v1/repo-groups", {
      name: body.name,
      agentImage: body.agentImage ?? null,
      description: body.description ?? null,
      memberRepoIds: body.memberRepoIds,
    });
  }

  async updateRepoGroup(
    id: string,
    body: {
      name: string;
      agentImage?: string | null;
      description?: string | null;
      memberRepoIds: string[];
    },
  ): Promise<RepoGroupSummary> {
    return this.put(`/api/v1/repo-groups/${id}`, {
      name: body.name,
      agentImage: body.agentImage ?? null,
      description: body.description ?? null,
      memberRepoIds: body.memberRepoIds,
    });
  }

  /**
   * Raw PUT of a group's test scope. Returns the status instead of throwing so a
   * spec can assert the 400 the server answers for a cycle or a non-member edge.
   */
  async putRepoGroupTestScope(
    id: string,
    body: {
      affectedOnly: boolean;
      dependencies: { repoId: string; dependsOnRepoIds: string[] }[];
    },
  ): Promise<{ status: number; body: string }> {
    const headers: Record<string, string> = await this.authHeaders();
    headers["Content-Type"] = "application/json";
    const res = await fetch(`${this.baseUrl}/api/v1/repo-groups/${id}/test-scope`, {
      method: "PUT",
      headers,
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.text() };
  }

  async deleteRepoGroup(id: string): Promise<void> {
    return this.delete(`/api/v1/repo-groups/${id}`);
  }

  // ── Organizations ────────────────────────────────────────────────

  async listOrganizations(
    search?: string,
  ): Promise<PageResponse<{ id: string; slug: string; displayName: string }>> {
    const qs = search ? `?search=${encodeURIComponent(search)}&size=100` : "?size=100";
    return this.get(`/api/v1/organizations${qs}`);
  }

  async createOrganization(body: {
    slug: string;
    displayName: string;
    description?: string | null;
  }): Promise<{ id: string; slug: string; displayName: string }> {
    const result = await this.post<{
      organization: { id: string; slug: string; displayName: string };
    }>("/api/v1/organizations", {
      slug: body.slug,
      displayName: body.displayName,
      description: body.description ?? null,
    });
    return result.organization;
  }

  async deleteOrganization(id: string): Promise<void> {
    return this.delete(`/api/v1/organizations/${id}`);
  }

  async deleteOrgGitHubCredential(orgId: string): Promise<void> {
    return this.delete(`/api/v1/organizations/${orgId}/github-credential`);
  }

  async deleteOrgAiCredential(orgId: string): Promise<void> {
    return this.delete(`/api/v1/organizations/${orgId}/ai-credential`);
  }

  // ── Autopilot ────────────────────────────────────────────────
  //
  // The Autopilot is a SINGLETON, org-wide, with no per-caller scope filter — every
  // method below mutates or reads state shared by every Playwright worker. Only
  // e2e/specs/autopilot.spec.ts is expected to call these; see that file's top-of-file comment for
  // the parallel-safety reasoning (serialised tests, generous-but-bounded maxParallel headroom,
  // disengage in afterAll).

  async getAutopilot(): Promise<AutopilotStatus> {
    return this.get("/api/v1/autopilot");
  }

  async updateAutopilot(update: { maxParallel?: number; maxAwaitingHuman?: number }): Promise<AutopilotStatus> {
    return this.patch("/api/v1/autopilot", update);
  }

  async engageAutopilot(): Promise<AutopilotStatus> {
    return this.post("/api/v1/autopilot/engage");
  }

  async disengageAutopilot(): Promise<AutopilotStatus> {
    return this.post("/api/v1/autopilot/disengage");
  }

  /** Runs one tick synchronously and returns the resulting status — see AUTOPILOT_ENABLED=false
   *  in docker-compose.e2e.yaml for why this manual endpoint, not the 30s scheduler, drives
   *  every Autopilot assertion in this suite. */
  async tickAutopilot(): Promise<AutopilotStatus> {
    return this.post("/api/v1/autopilot/tick");
  }

  // ── Polling helpers ──────────────────────────────────────────────

  async waitForRunStatus(
    runId: string,
    targetStatuses: string[],
    timeoutMs = 60_000,
    pollIntervalMs = 2_000,
  ): Promise<WorkflowRun> {
    const run = await pollUntil(
      async () => {
        const current = await this.getRun(runId);
        return targetStatuses.includes(current.status) ? current : undefined;
      },
      timeoutMs,
      pollIntervalMs,
    );
    if (run) return run;
    throw new Error(
      `Run ${runId} did not reach status [${targetStatuses.join(", ")}] within ${timeoutMs}ms`,
    );
  }

  async waitForTaskStatus(
    taskId: string,
    targetStatuses: string[],
    timeoutMs = 60_000,
    pollIntervalMs = 2_000,
  ): Promise<Task> {
    const task = await pollUntil(
      async () => {
        const current = await this.getTask(taskId);
        return targetStatuses.includes(current.status) ? current : undefined;
      },
      timeoutMs,
      pollIntervalMs,
    );
    if (task) return task;
    throw new Error(
      `Task ${taskId} did not reach status [${targetStatuses.join(", ")}] within ${timeoutMs}ms`,
    );
  }

  async waitForNodeStatus(
    runId: string,
    nodeLabel: string,
    targetStatuses: string[],
    timeoutMs = 60_000,
    pollIntervalMs = 2_000,
  ): Promise<NodeExecution> {
    const exec = await pollUntil(
      async () =>
        (await this.getRun(runId)).nodeExecutions.find(
          (ne) => ne.label === nodeLabel && targetStatuses.includes(ne.status),
        ),
      timeoutMs,
      pollIntervalMs,
    );
    if (exec) return exec;
    throw new Error(
      `Node "${nodeLabel}" in run ${runId} did not reach [${targetStatuses.join(", ")}] within ${timeoutMs}ms`,
    );
  }

  /**
   * Waits for a run's node to open its human gate. A run that ends first fails here at once, rather
   * than as a timeout that hides why. The default budget is for a runner busy rebuilding images, where
   * a gate a quiet runner opens in seconds can take minutes; a gate that opens returns at once.
   */
  async waitForGate(
    runId: string,
    nodeLabel: string,
    timeoutMs = RUN_STEP_TIMEOUT_MS,
    pollIntervalMs = 2_000,
  ): Promise<NodeExecution> {
    const exec = await pollUntil(
      async () => {
        const run = await this.getRun(runId);
        const gate = run.nodeExecutions.find((ne) => ne.label === nodeLabel && ne.status === "awaiting_human");
        if (gate) return gate;
        if (RUN_ENDED.includes(run.status)) {
          throw new Error(`Run ${runId} is ${run.status} before its "${nodeLabel}" gate opened`);
        }
        return undefined;
      },
      timeoutMs,
      pollIntervalMs,
    );
    if (exec) return exec;
    throw new Error(`Node "${nodeLabel}" in run ${runId} did not open its gate within ${timeoutMs}ms`);
  }

  /** Waits for a run to complete. A run that ends any other way fails here at once. */
  async waitForRunCompletion(
    runId: string,
    timeoutMs = RUN_STEP_TIMEOUT_MS,
    pollIntervalMs = 2_000,
  ): Promise<WorkflowRun> {
    const run = await pollUntil(
      async () => {
        const current = await this.getRun(runId);
        if (current.status === "completed") return current;
        if (RUN_ENDED.includes(current.status)) {
          throw new Error(`Run ${runId} is ${current.status}, not completed`);
        }
        return undefined;
      },
      timeoutMs,
      pollIntervalMs,
    );
    if (run) return run;
    throw new Error(`Run ${runId} did not complete within ${timeoutMs}ms`);
  }

  /**
   * {@link waitForNodeStatus} for one iteration of the node, e.g. a re-run after a loop-back. A run
   * that ends before the iteration gets there fails here at once.
   */
  async waitForNodeIteration(
    runId: string,
    nodeLabel: string,
    iteration: number,
    targetStatuses: string[],
    timeoutMs = 60_000,
    pollIntervalMs = 2_000,
  ): Promise<NodeExecution> {
    const exec = await pollUntil(
      async () => {
        const run = await this.getRun(runId);
        const found = run.nodeExecutions.find(
          (ne) => ne.label === nodeLabel && ne.iteration === iteration && targetStatuses.includes(ne.status),
        );
        if (found) return found;
        if (RUN_ENDED.includes(run.status)) {
          throw new Error(`Run ${runId} is ${run.status} before "${nodeLabel}" iteration ${iteration} got there`);
        }
        return undefined;
      },
      timeoutMs,
      pollIntervalMs,
    );
    if (exec) return exec;
    throw new Error(
      `Node "${nodeLabel}" iteration ${iteration} in run ${runId} did not reach ` +
        `[${targetStatuses.join(", ")}] within ${timeoutMs}ms`,
    );
  }
}

/**
 * What {@link TestApiClient.waitForGate} and {@link TestApiClient.waitForRunCompletion} allow one step
 * of a run: a step a quiet runner finishes in seconds, and a runner rebuilding images pushed past the
 * old 60 s for a whole test. A stuck step burns it all, so it stays small: a wedge that stalls every
 * run-driving gate test costs about 14 x 75 s x 2 attempts / 4 workers, under 9 minutes.
 */
export const RUN_STEP_TIMEOUT_MS = 75_000;

/** A test that waits for its run twice, gate then completion, plus the UI between them. */
export const TWO_RUN_STEPS_TEST_TIMEOUT_MS = 2 * RUN_STEP_TIMEOUT_MS + 60_000;

// Statuses a run does not leave without a person: completed, failed, cancelled, blocked, paused, or
// parked for a retry.
const RUN_ENDED = ["completed", "failed", "cancelled", "blocked", "paused", "awaiting_retry"];

/** Reads every `intervalMs` until `read` returns a value; the last read lands at the deadline. */
async function pollUntil<T>(
  read: () => Promise<T | undefined>,
  timeoutMs: number,
  intervalMs: number,
): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await read();
    if (found !== undefined) return found;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return undefined;
    await sleep(Math.min(intervalMs, remaining));
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
