/**
 * Covers `GET .../presign?method=PUT&size=...` admission, asked from inside the node through its
 * Worker: a missing/invalid `size` (400), a declaration past the run's upload budget (413, with
 * budget fields in the body), a declaration the store itself then enforces on the actual bytes (see
 * `ObjectStorePresignIntegrationTest#urlSignedForNBytes_acceptsExactlyN_refusesOffByOneAndEmpty` for
 * why only `>= 400` is asserted on the store's own refusal, not a specific code), and a cancelled node,
 * which can presign nothing: its Worker refuses its secret (401) before the api-server's closed-run
 * check (409, `InternalArtifactControllerTest`) is reached. See
 * `docs/decisions/2026-11-18---01-agent-uploads-are-sized-and-budgeted-per-run.md`.
 */
import { test, expect } from "../fixtures";
import {
  agentContainersForRun,
  agentWorkload,
  probeAsEndedNode,
  probeAsNode,
  putFromWorkload,
  workloadNetworkOf,
  type AgentWorkload,
  type ProbeResult,
  type WorkloadNetwork,
} from "../helpers/docker";
import { expectHeldNodePlacement, HELD_NODES, startHeldRun } from "../helpers/held-node";
import { expandPath, EXECUTION_SCOPED_PREFIX } from "../helpers/agent-routes";

const ONE_TIB_BYTES = (1024 ** 4).toString();

/**
 * `presignPath` is the already-expanded `.../presign` route, asked by `node` through its Worker, from
 * a fresh container on `ended` once the node's own is gone; `objectPath` and `method` become its
 * `path`/`method` query params, with `size` added only when given.
 */
async function presignProbe(
  node: AgentWorkload,
  presignPath: string,
  objectPath: string,
  method: "GET" | "PUT",
  size?: string,
  ended?: WorkloadNetwork,
): Promise<ProbeResult> {
  const query = new URLSearchParams({ path: objectPath, method });
  if (size !== undefined) {
    query.set("size", size);
  }
  const path = `${presignPath}?${query.toString()}`;
  return ended
    ? probeAsEndedNode(node, ended, "GET", path, node.jobSecret)
    : probeAsNode(node, "GET", path, node.jobSecret);
}

test.describe("Artifact upload admission", () => {
  // A first node's secret is minted by its Worker at launch, a warm pod's later node's by that pod.
  for (const held of HELD_NODES) {
    test(`size and budget admission, store enforcement, and no presign once cancelled, for ${held.kind}`, async ({
      api,
      cloneableProject,
    }) => {
      test.setTimeout(300_000);

      // The checked node holds until its run is cancelled, so agentWorkload finds it running.
      const run = await startHeldRun(api, cloneableProject, held, "upload-admission");

      try {
        const exec = await api.waitForNodeStatus(run.id, held.label, ["running"], 180_000);
        const execId = exec.id;
        const workload = await agentWorkload(run.id, execId);
        await expectHeldNodePlacement(workload.container, execId, held);
        const presignPath = expandPath(`${EXECUTION_SCOPED_PREFIX}/presign`, run.id, execId);
        const uploadPath = `${workload.outputPath}sized-upload.txt`;
        // A node's processes can start before its Worker records the hash of its secret, and until then
        // every presign is refused.
        await expect
          .poll(async () => (await presignProbe(workload, presignPath, uploadPath, "GET")).status, { timeout: 60_000 })
          .toBe(200);

        // Missing size on a PUT presign.
        const missingSize = await presignProbe(workload, presignPath, uploadPath, "PUT");
        expect(missingSize.status).toBe(400);

        // Declaring far more than the run's upload budget (default 512 MiB).
        const overBudget = await presignProbe(workload, presignPath, uploadPath, "PUT", ONE_TIB_BYTES);
        expect(overBudget.status).toBe(413);
        expect(overBudget.json.budgetBytes).toBe(536_870_912);
        // Zero for a first node; a later node's run has already booked the outputs `first` uploaded
        // through the sized CLI.
        const bookedBytes = overBudget.json.bookedBytes;
        expect(typeof bookedBytes).toBe("number");
        expect(bookedBytes as number).toBeGreaterThanOrEqual(0);
        expect(bookedBytes as number).toBeLessThan(536_870_912);
        expect(overBudget.json.declaredBytes).toBe(Number(ONE_TIB_BYTES));
        expect(overBudget.json.error).toContain("budgetBytes=536870912");
        expect(overBudget.json.error).toContain(`bookedBytes=${bookedBytes}`);
        expect(overBudget.json.error).toContain(`declaredBytes=${ONE_TIB_BYTES}`);
        expect(overBudget.json.url).toBeUndefined();

        // A declaration the budget admits, signed for exactly 5 bytes.
        const admitted = await presignProbe(workload, presignPath, uploadPath, "PUT", "5");
        expect(admitted.status).toBe(200);
        const signedUrl = admitted.json.url as string;
        expect(typeof signedUrl).toBe("string");

        // The store itself refuses a body whose length doesn't match what was signed.
        const mismatchedStatus = await putFromWorkload(workload.container, signedUrl, "123456");
        expect(mismatchedStatus).toBeGreaterThanOrEqual(400);

        // The same URL still accepts a body at exactly the signed length.
        const matchedStatus = await putFromWorkload(workload.container, signedUrl, "12345");
        expect(matchedStatus).toBeGreaterThanOrEqual(200);
        expect(matchedStatus).toBeLessThan(300);

        // Read now: the cancel removes the node's container.
        const network = await workloadNetworkOf(workload);
        await api.cancelRun(run.id);
        // The Worker refuses the node's secret from the moment the cancel reaches it, and only then
        // removes its container, so the removal says the refusal is in place.
        await expect
          .poll(async () => (await agentContainersForRun(run.id)).some((c) => c.name === workload.container), {
            message: "the cancel removed the node's container",
            timeout: 90_000,
            intervals: [2_000],
          })
          .toBe(false);

        // A cancelled node can presign nothing: neither an upload nor a read.
        const afterCancelPut = await presignProbe(
          workload,
          presignPath,
          `${workload.outputPath}sized-upload-after-cancel.txt`,
          "PUT",
          "5",
          network,
        );
        expect(afterCancelPut.status).toBe(401);
        expect(afterCancelPut.json.url).toBeUndefined();
        const afterCancelGet = await presignProbe(workload, presignPath, uploadPath, "GET", undefined, network);
        expect(afterCancelGet.status).toBe(401);
        expect(afterCancelGet.json.url).toBeUndefined();
      } finally {
        await api.cancelRun(run.id).catch(() => {});
      }
    });
  }
});
