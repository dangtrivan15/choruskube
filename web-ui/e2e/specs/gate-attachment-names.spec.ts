// Covers the gate-decision intake's name check: a non-plain attachment name is refused with a
// fixed 400 before anything is recorded or signalled, the gate stays awaiting a decision, and the
// same decision with honest refs then reaches the next node under the gate's label. Also checks
// that a run start refuses the same shape of name, so the two intakes agree on one rule.
import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";

test.describe("Gate attachment names", () => {
  test("a non-plain attachment name is refused; the honest decision then reaches the next node", async ({
    api,
  }) => {
    const template = await api.getTemplateByName("e2e-gate-attachment-input");
    const runName = uniqueName("gate-attach-name");
    const run = await api.startRun({
      graphTemplateId: template.id,
      name: runName,
    });

    try {
      const exec = await api.waitForNodeStatus(run.id, "review_gate", ["awaiting_human"], 60_000);

      const { attachmentRefs } = await api.uploadGateAttachments(run.id, exec.id, [
        { name: "reviewer-note.txt", content: "looks good" },
      ]);
      const ownKey = JSON.parse(attachmentRefs)["reviewer-note.txt"] as string;

      const forgedRes = await api.signalNodeRaw(run.id, exec.id, {
        decision: "approved",
        attachmentRefs: JSON.stringify({ "a/b.txt": ownKey }),
      });
      expect(forgedRes.status).toBe(400);
      expect(forgedRes.body).toContain("attachmentRefs must name each file by a plain file name");
      expect(forgedRes.body).not.toContain("a/b.txt");

      const reloaded = await api.getRun(run.id);
      const reloadedExec = reloaded.nodeExecutions.find((ne) => ne.id === exec.id);
      expect(reloadedExec?.status).toBe("awaiting_human");

      // The honest refs the upload itself returned now decide the gate; consume's
      // --expect-input review_gate/reviewer-note.txt proves the attachment landed there.
      await api.signalNode(run.id, exec.id, { decision: "approved", attachmentRefs });

      const finished = await api.waitForRunStatus(run.id, ["completed"], 60_000);
      expect(finished.status).toBe("completed");
      await api.waitForNodeStatus(run.id, "consume", ["completed"], 10_000);
    } finally {
      await api.cancelRun(run.id).catch(() => {});
    }
  });

  test("a run start with the same shape of non-plain name is refused too", async ({ api }) => {
    const template = await api.getTemplateByName("e2e-gate-attachment-input");

    const uploaded = await api.uploadStagingAttachments([{ name: "x.txt", content: "x" }]);
    const ownKey = JSON.parse(uploaded.stagingRefs)["x.txt"] as string;

    // A run name past 30 chars is stored truncated, so the absence check below would pass even
    // if a refused start had saved its run.
    const runName = uniqueName("e2e-gan-st");
    const startRes = await api.startRunRaw({
      graphTemplateId: template.id,
      name: runName,
      inputAttachmentRefs: JSON.stringify({ "a/b.txt": ownKey }),
    });
    expect(startRes.status).toBe(400);

    const runs = await api.listRuns(undefined, runName);
    expect(runs.content).toHaveLength(0);
  });
});
