import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";

/**
 * A node with several predecessors is activated once per predecessor that completes, and only the
 * first activation may create its execution: the table holds one row per (run, node, iteration),
 * and a node running without its row fails the run.
 */
test.describe("Fan-in", () => {
  test("e2e-parallel-fanout runs merge once, after all three branches, and completes", async ({ api }) => {
    // branch_b alone runs `slow --delay 120` (E2eTestDataSeeder#seedParallelFanout).
    test.setTimeout(360_000);
    const template = await api.getTemplateByName("e2e-parallel-fanout");
    const started = await api.startRun({ graphTemplateId: template.id, name: uniqueName("e2e-fan-in") });

    try {
      const run = await api.waitForRunStatus(
        started.id,
        ["completed", "failed", "awaiting_retry", "cancelled"],
        300_000,
      );
      expect(run.status).toBe("completed");

      for (const label of ["start", "branch_a", "branch_b", "branch_c", "merge"]) {
        const executions = run.nodeExecutions
          .filter((ne) => ne.label === label)
          .map((ne) => ({ status: ne.status, iteration: ne.iteration }));
        expect(executions, `${label} runs once`).toEqual([{ status: "completed", iteration: 1 }]);
      }
    } finally {
      await api.cancelRun(started.id).catch(() => undefined);
    }
  });
});
