/**
 * Why this spec reads real secrets from containers and its routes from `/v3/api-docs`:
 * docs/decisions/2026-11-13---03-live-cross-run-proof-reads-containers-and-the-api-description.md.
 */
import { test, expect } from "../fixtures";
import { agentWorkload, probeAsNode, type AgentWorkload } from "../helpers/docker";
import { expectHeldNodePlacement, HELD_NODES, startHeldRun } from "../helpers/held-node";
import {
  executionScopedOperations,
  expandPath,
  missingFloorRoutes,
  EXECUTION_SCOPED_PREFIX,
} from "../helpers/agent-routes";

const API_BASE_URL = process.env.E2E_API_URL ?? "http://localhost:28080";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Sent from inside `node`'s container to its Worker, as the node's own CLIs call. */
async function probe(
  node: AgentWorkload,
  method: string,
  path: string,
  bearer: string,
  body?: unknown,
): Promise<number> {
  const requestBody = WRITE_METHODS.has(method) ? JSON.stringify(body ?? {}) : undefined;
  return (await probeAsNode(node, method, path, bearer, requestBody)).status;
}

/** `path`'s own run-storage prefix (its first segment) replaced, so it sits outside every run's tree. */
function outsideStoragePrefix(path: string): string {
  const segments = path.split("/");
  segments[0] = `${segments[0]}-outside`;
  return segments.join("/");
}

test.describe("Agent run-scope boundary", () => {
  // A first node's secret is minted by its Worker at launch, a warm pod's later node's by that pod.
  for (const held of HELD_NODES) {
    test(`a job secret of ${held.kind} in one run is refused on every agent route outside that run`, async ({
      api,
      workerRepo,
      cloneableProject,
    }) => {
      test.setTimeout(360_000);

      // The checked node holds until its run is cancelled, so agentWorkload finds it running.
      const runA = await startHeldRun(api, cloneableProject, held, "run-scope-a");
      const runB = await startHeldRun(api, cloneableProject, held, "run-scope-b");

      try {
        const [heldInA, heldInB] = await Promise.all([
          api.waitForNodeStatus(runA.id, held.label, ["running"], 180_000),
          api.waitForNodeStatus(runB.id, held.label, ["running"], 180_000),
        ]);
        const execIdA = heldInA.id;
        const execIdB = heldInB.id;

        const [workloadA, workloadB] = await Promise.all([
          agentWorkload(runA.id, execIdA),
          agentWorkload(runB.id, execIdB),
        ]);
        await expectHeldNodePlacement(workloadA.container, execIdA, held);
        await expectHeldNodePlacement(workloadB.container, execIdB, held);
        const secretA = workloadA.jobSecret;
        // The Worker forwards no bare execution path, so the control reads one below it.
        const controlPath = expandPath(`${EXECUTION_SCOPED_PREFIX}/valid-decisions`, runA.id, execIdA);
        const ownPathOfB = expandPath(`${EXECUTION_SCOPED_PREFIX}/valid-decisions`, runB.id, execIdB);
        // A node's processes can start before its Worker records the hash of its secret; until then every
        // route refuses it, and the refusals below would prove nothing.
        await expect.poll(() => probe(workloadA, "GET", controlPath, secretA), { timeout: 60_000 }).toBe(200);

        const apiDocsRes = await fetch(`${API_BASE_URL}/v3/api-docs`);
        expect(apiDocsRes.ok).toBe(true);
        const ops = executionScopedOperations(await apiDocsRes.json());

        expect(missingFloorRoutes(ops)).toEqual([]);

        const mismatches: string[] = [];
        const check = async (label: string, expected: number, method: string, path: string, body?: unknown) => {
          const status = await probe(workloadA, method, path, secretA, body);
          if (status !== expected) {
            mismatches.push(`${label}: expected ${expected}, got ${status}`);
          }
        };
        // The Worker re-resolves a stale cached hash under the run the path names: on another run's path
        // that fails (503) and can drop the hash. So it is refreshed on `ownPath`, its execution's own run's
        // path, before the probe and again before one retry of a 503.
        const checkOutsideOwnRun = async (
          label: string,
          expected: number,
          ownPath: string,
          method: string,
          path: string,
        ) => {
          const refreshThenProbe = async () => {
            await probe(workloadA, "GET", ownPath, secretA);
            return probe(workloadA, method, path, secretA);
          };
          const first = await refreshThenProbe();
          const status = first === 503 ? await refreshThenProbe() : first;
          if (status !== expected) {
            mismatches.push(`${label}: expected ${expected}, got ${status}`);
          }
        };

        for (const op of ops) {
          const label = `${op.method} ${op.template}`;
          // The Worker answers the bare execution path 404 whatever the secret: it forwards none.
          const refused = op.template === EXECUTION_SCOPED_PREFIX ? 404 : 401;

          await check(
            `${label} [B's execution in B's path]`,
            refused,
            op.method,
            expandPath(op.template, runB.id, execIdB),
          );
          await checkOutsideOwnRun(
            `${label} [B's execution in A's path]`,
            refused,
            ownPathOfB,
            op.method,
            expandPath(op.template, runA.id, execIdB),
          );
          await checkOutsideOwnRun(
            `${label} [A's execution in B's path]`,
            refused,
            controlPath,
            op.method,
            expandPath(op.template, runB.id, execIdA),
          );
        }

        // Positive control: without it, a secret no route accepts would pass every refusal above.
        await check("GET positive control", 200, "GET", controlPath);
        const presignControlPath =
          expandPath(`${EXECUTION_SCOPED_PREFIX}/presign`, runA.id, execIdA) +
          `?path=${encodeURIComponent(`${workloadA.outputPath}probe.txt`)}&method=GET`;
        await check("GET presign positive control", 200, "GET", presignControlPath);

        // Body-reference probes, all on run A's own path with run A's secret.
        const statusPath = expandPath(`${EXECUTION_SCOPED_PREFIX}/status`, runA.id, execIdA);
        await check("PUT status [artifactRefs in B's tree]", 400, "PUT", statusPath, {
          status: "running",
          artifactRefs: JSON.stringify({ out: `${workloadB.outputPath}x` }),
        });
        await check("PUT status [artifactRefs outside A's storage prefix]", 400, "PUT", statusPath, {
          status: "running",
          artifactRefs: JSON.stringify({ out: `${outsideStoragePrefix(workloadA.outputPath)}x` }),
        });

        const pullRequestsPath = expandPath(`${EXECUTION_SCOPED_PREFIX}/pull-requests`, runA.id, execIdA);
        await check("POST pull-requests [repo outside A]", 404, "POST", pullRequestsPath, {
          gitRepoId: workerRepo.gitRepo.id,
          prUrl: "https://example.invalid/e2e-run-scope/pull/1",
        });

        const repoBasesPath = expandPath(`${EXECUTION_SCOPED_PREFIX}/repo-bases`, runA.id, execIdA);
        await check("POST repo-bases [repo outside A]", 404, "POST", repoBasesPath, {
          repos: [{ gitRepoId: workerRepo.gitRepo.id, outcome: "unavailable" }],
        });

        const presignOutsidePath =
          expandPath(`${EXECUTION_SCOPED_PREFIX}/presign`, runA.id, execIdA) +
          `?path=${encodeURIComponent(`${workloadB.outputPath}x`)}&method=GET`;
        await check("GET presign [B's object]", 403, "GET", presignOutsidePath);

        expect(mismatches).toEqual([]);
      } finally {
        await api.cancelRun(runA.id).catch(() => {});
        await api.cancelRun(runB.id).catch(() => {});
      }
    });
  }
});
