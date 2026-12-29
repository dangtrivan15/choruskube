import { defineConfig, devices } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const AUTH_FILE = join(__dirname, "e2e/.auth/user.json");

/**
 * Playwright E2E configuration for ChorusKube Web UI.
 *
 * Expects the full Docker Compose stack to be running in e2e mode:
 *   - Web UI on port 23000
 *   - API server on port 28080
 *   - Temporal, PostgreSQL, object storage
 *
 * Core runs single-tenant with no OIDC provider — the setup project
 * snapshots auth-free storage state for reuse by all tests, and starts
 * the long-running work a spec only asserts on later (*.setup.ts).
 *
 * (Override base URL via E2E_BASE_URL if needed.)
 *
 * Every spec that creates a named resource (Run/Epic/Task title, GitRepo,
 * RepoGroup, ...) namespaces it via `uniqueName` (see e2e/helpers/api-client.ts)
 * so concurrent workers never collide over the one shared backend stack.
 *
 * Run with: npx playwright test
 * Parallel: E2E_WORKERS=4 npx playwright test
 */
export default defineConfig({
  testDir: "./e2e/specs",
  outputDir: "./e2e/test-results",

  /* Workers driven by E2E_WORKERS; omitting it reproduces today's serial
   * behavior exactly (local dev, and any caller that doesn't opt in). */
  workers: process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : 1,
  fullyParallel: true,

  /* Fail the build on any test.only left in source code */
  forbidOnly: !!process.env.CI,

  /* Retry failed tests once in CI */
  retries: process.env.CI ? 1 : 0,

  /* One directory drives both reporters. PLAYWRIGHT_HTML_OUTPUT_DIR is set by the e2e
   * Gradle task to relocate reports into the shared reports root; it is honored by the
   * HTML reporter only, so the JSON reporter has to be pointed at the same place
   * explicitly or it is written where nothing looks for it.
   *
   * The JSON reporter is unconditional — the in-pod e2ePlaywright Gradle task never sets
   * CI (it drives Playwright via E2E_WORKERS/PLAYWRIGHT_HTML_OUTPUT_DIR instead), so
   * gating results.json behind CI would leave a dogfood run's failing specs unharvested by
   * the report index. HTML stays CI-only: it's the larger, slower artifact, and CI is
   * still the right signal for whether to produce it. HTML is listed first when both are
   * present; that order keeps the JSON file safe from the HTML reporter's folder-clear
   * step. */
  reporter: (() => {
    const reportDir = process.env.PLAYWRIGHT_HTML_OUTPUT_DIR ?? "./e2e/playwright-report";
    const json: ["json", { outputFile: string }] = [
      "json",
      { outputFile: `${reportDir}/results.json` },
    ];
    return process.env.CI
      ? [["html", { outputFolder: reportDir }], json, ["list"]]
      : [json, ["list"]];
  })(),

  use: {
    /* Base URL for the web UI served by Docker Compose */
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:23000",

    /* Retain the trace of any attempt that FAILED, including one a retry later turns green.
     * `on-first-retry` traces the retry instead, so a flake that passes on retry keeps a trace
     * of the passing run and none of the failure. */
    trace: "retain-on-failure",

    /* Screenshot on failure */
    screenshot: "only-on-failure",
  },

  projects: [
    { name: "setup", testMatch: /\.setup\.ts$/ },
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], storageState: AUTH_FILE },
      grepInvert: /@worker-restart|@gate-decision-recovery/,
      dependencies: ["setup"],
    },
    /* Restarts the stack's one Worker, which every run in flight depends on, so it runs alone: only
     * when E2E_WORKER_RESTART is set, as the root build's :e2eWorkerRestart sets it once the rest of the
     * suite has run. A dependency on chromium instead would run the whole suite before any filtered run.
     * It drives no browser, so it needs no setup. */
    ...(process.env.E2E_WORKER_RESTART ? [{ name: "worker-restart", grep: /@worker-restart/ }] : []),
    /* Pauses the orchestrator and crashes the api-server mid-decision, which every run in flight
     * depends on, so it runs alone and last, only when the root build's :e2eGateDecisionRecovery sets
     * E2E_GATE_DECISION_RECOVERY. It drives no browser, so it needs no setup. */
    ...(process.env.E2E_GATE_DECISION_RECOVERY
      ? [{ name: "gate-decision-recovery", grep: /@gate-decision-recovery/ }]
      : []),
  ],

  /* Global timeout per test */
  timeout: 60_000,

  /* Expect timeout */
  expect: {
    timeout: 10_000,
  },
});
