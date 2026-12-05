/**
 * Custom Playwright fixtures for ChorusKube E2E tests.
 *
 * Extends the base test with:
 *   - a `context` that makes toasts click-through and, when a test fails, attaches the
 *     browser's errors (`browser-errors`)
 *   - `api`: a TestApiClient instance for backend orchestration
 *   - Page Objects for each major UI area
 */
import { test as base } from "@playwright/test";
import {
  TestApiClient,
  uniqueName,
  type GitRepo,
  type RepoGroupSummary,
  type WorkflowRun,
} from "../helpers/api-client";
import { recordBrowserErrors } from "../helpers/browser-errors";
import { installToastClickThrough } from "../helpers/toast";
import { NavigationPage } from "../pages/navigation.page";
import { RunListPage } from "../pages/run-list.page";
import { RunMonitorPage } from "../pages/run-monitor.page";
import { RoadmapPage } from "../pages/roadmap.page";
import { MilestonesPage } from "../pages/milestones.page";
import { RoadmapBoardPage } from "../pages/roadmap-board.page";
import { TaskBoardPage } from "../pages/task-board.page";
import { StoryBoardPage } from "../pages/story-board.page";
import { RoadmapGraphPage } from "../pages/roadmap-graph.page";
import { EpicDetailPage } from "../pages/epic-detail.page";
import { ApprovalsPage } from "../pages/approvals.page";
import { DocsPage } from "../pages/docs.page";
import { AutopilotPage } from "../pages/autopilot.page";
import { AnalyticsPage } from "../pages/analytics.page";

export interface TestFixtures {
  api: TestApiClient;
  navigationPage: NavigationPage;
  runListPage: RunListPage;
  runMonitorPage: RunMonitorPage;
  roadmapPage: RoadmapPage;
  milestonesPage: MilestonesPage;
  roadmapBoardPage: RoadmapBoardPage;
  taskBoardPage: TaskBoardPage;
  storyBoardPage: StoryBoardPage;
  roadmapGraphPage: RoadmapGraphPage;
  epicDetailPage: EpicDetailPage;
  approvalsPage: ApprovalsPage;
  docsPage: DocsPage;
  autopilotPage: AutopilotPage;
  analyticsPage: AnalyticsPage;
}

/** A GitRepo + RepoGroup dedicated to the current Playwright worker. */
export interface WorkerRepoFixture {
  gitRepo: GitRepo;
  repoGroup: RepoGroupSummary;
}

/**
 * URL prefix every `workerRepo` GitRepo is minted under.
 *
 * `GET /api/v1/git-repos` sorts by `url` ascending, and "example.invalid" sorts
 * ahead of the seeded "github.com" rows — so worker repos occupy the head of
 * that list as soon as any worker materializes one. Specs that need the *seeded*
 * repos specifically must exclude this prefix rather than index into the list.
 */
export const WORKER_REPO_URL_PREFIX = "https://example.invalid/e2e-worker/";

/**
 * Narrows a `listGitRepos()` page to the rows `E2eTestDataSeeder` seeded,
 * dropping every worker's `workerRepo`. Use this in specs that need a *stable*
 * repo set — ones that index into the list, slice it, or drive a checkbox per
 * entry — since how many worker repos exist depends on which tests have run.
 */
export function seededRepos<T extends { url: string }>(repos: T[]): T[] {
  return repos.filter((r) => !r.url.startsWith(WORKER_REPO_URL_PREFIX));
}

export interface WorkerFixtures {
  workerRepo: WorkerRepoFixture;
  cloneableProject: RepoGroupSummary;
  failedRun: WorkflowRun;
  completedRun: WorkflowRun;
  parkedGateRun: WorkflowRun;
}

/**
 * The newest run named exactly `name` that is already at `status`, or else a new `templateName` run
 * by that name, waited on until it gets there. Backs the read-only run fixtures below; the name must
 * be stable per worker slot, for the reasons `workerRepo` gives.
 */
async function adoptOrStartRun(
  api: TestApiClient,
  templateName: string,
  name: string,
  status: string,
  timeoutMs: number,
): Promise<WorkflowRun> {
  const existing = (await api.listRuns(status, name)).content.find((r) => r.name === name);
  if (existing) return api.getRun(existing.id);
  const template = await api.getTemplateByName(templateName);
  const started = await api.startRun({ graphTemplateId: template.id, name });
  return api.waitForRunStatus(started.id, [status], timeoutMs);
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  context: async ({ context }, use, testInfo) => {
    await installToastClickThrough(context);
    const attachBrowserErrors = recordBrowserErrors(context);
    await use(context);
    await attachBrowserErrors(testInfo);
  },

  api: async ({}, use) => {
    const client = new TestApiClient();
    await use(client);
  },

  // Worker-scoped: created once per worker (Playwright caches worker-scoped
  // fixtures for the life of the worker process) and shared by every test
  // that runs in it, so specs needing "a repo of their own" don't each mint a
  // fresh GitRepo/RepoGroup pair. Fetch-or-create so a fixture re-used across
  // an aborted-then-retried worker slot doesn't fail on a name/URL conflict.
  //
  // Deliberately NOT uniqueName(): that helper mints a fresh Date.now()+counter
  // suffix on every call, so two calls for the *same* worker slot would never
  // resolve to the same name/URL and the fetch-or-create lookup below could never
  // hit. The name only needs to be stable per slot and distinct across slots, so
  // it's built directly from the worker index — the same thing uniqueName() uses
  // for its own collision-safety, minus the per-call suffix.
  workerRepo: [
    async ({}, use, workerInfo) => {
      const api = new TestApiClient();
      const name = `e2e-worker-repo-w${workerInfo.parallelIndex}`;
      const url = `${WORKER_REPO_URL_PREFIX}${name}.git`;

      const existingRepos = await api.listGitRepos();
      let gitRepo = existingRepos.content.find((r) => r.url === url);
      if (!gitRepo) {
        gitRepo = await api.createGitRepo({ url });
      }

      const existingGroups = await api.listRepoGroups();
      let repoGroup = existingGroups.find((g) => g.name === name);
      if (!repoGroup) {
        repoGroup = await api.createRepoGroup({ name, memberRepoIds: [gitRepo.id] });
      }

      await use({ gitRepo, repoGroup });
    },
    { scope: "worker" },
  ],

  // A RepoGroup over e2e-test/mock-repo, which the e2e agent image can clone: runs on workerRepo
  // fail at the clone. Worker-scoped and fetch-or-create, with a per-slot name, for the reasons
  // workerRepo gives above.
  cloneableProject: [
    async ({}, use, workerInfo) => {
      const api = new TestApiClient();
      const name = `e2e-cloneable-project-w${workerInfo.parallelIndex}`;

      let group = (await api.listRepoGroups()).find((g) => g.name === name);
      if (!group) {
        const mockRepo = seededRepos((await api.listGitRepos()).content).find((r) =>
          r.url.endsWith("/e2e-test/mock-repo"),
        );
        if (!mockRepo) {
          throw new Error("E2eTestDataSeeder must seed e2e-test/mock-repo for cloneableProject");
        }
        group = await api.createRepoGroup({ name, memberRepoIds: [mockRepo.id] });
      }

      await use(group);
    },
    { scope: "worker" },
  ],

  // An e2e-failure-pipeline run: its one node hangs until the 60s node timeout fails it, and the run
  // parks in awaiting_retry. Each such run costs that minute, so specs share it and must only read
  // it — a retry or cancel changes what every later reader sees.
  failedRun: [
    async ({}, use, workerInfo) => {
      const api = new TestApiClient();
      const run = await adoptOrStartRun(
        api,
        "e2e-failure-pipeline",
        `e2e-failed-run-w${workerInfo.parallelIndex}`,
        "awaiting_retry",
        150_000,
      );
      if (!run.nodeExecutions.some((ne) => ne.label === "failing_step" && ne.status === "failed")) {
        throw new Error(`run ${run.id} is awaiting_retry, but its failing_step did not fail`);
      }
      await use(run);
    },
    { scope: "worker", timeout: 180_000 },
  ],

  // A completed e2e-linear-pipeline run, shared like failedRun and read-only for the same reason.
  completedRun: [
    async ({}, use, workerInfo) => {
      const api = new TestApiClient();
      await use(
        await adoptOrStartRun(
          api,
          "e2e-linear-pipeline",
          `e2e-completed-run-w${workerInfo.parallelIndex}`,
          "completed",
          120_000,
        ),
      );
    },
    { scope: "worker", timeout: 150_000 },
  ],

  // An e2e-human-gate run parked at review_gate, read-only for the same reason as failedRun. A
  // fresh one per worker, cancelled at teardown: an open gate stays on every approvals page.
  parkedGateRun: [
    async ({}, use, workerInfo) => {
      const api = new TestApiClient();
      const template = await api.getTemplateByName("e2e-human-gate");
      // Short: run names past 30 characters are truncated server-side.
      const started = await api.startRun({
        graphTemplateId: template.id,
        name: uniqueName("parked-gate", workerInfo.parallelIndex),
      });
      try {
        await api.waitForNodeStatus(started.id, "review_gate", ["awaiting_human"], 60_000);
        await use(await api.getRun(started.id));
      } finally {
        await api.cancelRun(started.id).catch(() => {});
      }
    },
    { scope: "worker", timeout: 90_000 },
  ],

  navigationPage: async ({ page }, use) => {
    await use(new NavigationPage(page));
  },

  runListPage: async ({ page }, use) => {
    await use(new RunListPage(page));
  },

  runMonitorPage: async ({ page }, use) => {
    await use(new RunMonitorPage(page));
  },

  roadmapPage: async ({ page }, use) => {
    await use(new RoadmapPage(page));
  },

  milestonesPage: async ({ page }, use) => {
    await use(new MilestonesPage(page));
  },

  roadmapBoardPage: async ({ page }, use) => {
    await use(new RoadmapBoardPage(page));
  },

  taskBoardPage: async ({ page }, use) => {
    await use(new TaskBoardPage(page));
  },

  storyBoardPage: async ({ page }, use) => {
    await use(new StoryBoardPage(page));
  },

  roadmapGraphPage: async ({ page }, use) => {
    await use(new RoadmapGraphPage(page));
  },

  epicDetailPage: async ({ page }, use) => {
    await use(new EpicDetailPage(page));
  },

  approvalsPage: async ({ page }, use) => {
    await use(new ApprovalsPage(page));
  },

  docsPage: async ({ page }, use) => {
    await use(new DocsPage(page));
  },

  autopilotPage: async ({ page }, use) => {
    await use(new AutopilotPage(page));
  },

  analyticsPage: async ({ page }, use) => {
    await use(new AnalyticsPage(page));
  },
});

export { expect } from "@playwright/test";
