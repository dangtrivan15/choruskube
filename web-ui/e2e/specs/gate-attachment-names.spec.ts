// Covers the gate-decision intake's name check: an attachment name that is not a plain file name
// is refused with a fixed 400 before the gate is claimed or signalled, the gate stays awaiting a
// decision, and the honest decision then hands the attachment to the agent node after the gate
// under <gate label>/<file>. A run start refuses the same name, so both intakes hold one rule.
// See docs/decisions/2026-12-23---01-every-input-name-an-agent-receives-is-a-plain-file-name.md.
import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";

const TEMPLATE = "e2e-gate-attachment-input";
const NOT_PLAIN = "attachmentRefs must name each file by a plain file name";
const INPUT_REFS_REFUSED =
  "inputAttachmentRefs must each name a file in your own staging area, under a plain file name";
// A name the server's own upload could never return: it climbs out of the gate's input folder.
const FORGED_NAME = "../../reviewer-note.txt";

test.describe("Gate attachment names", () => {
  test("a forged attachment name is refused and the gate waits; the honest decision reaches the agent node", async ({
    api,
  }) => {
    test.setTimeout(300_000);
    const template = await api.getTemplateByName(TEMPLATE);
    const run = await api.startRun({ graphTemplateId: template.id, name: uniqueName("e2e-gan-gate") });

    try {
      const gate = await api.waitForNodeStatus(run.id, "review_gate", ["awaiting_human"], 120_000);
      const { attachmentRefs } = await api.uploadGateAttachments(run.id, gate.id, [
        { name: "reviewer-note.txt", content: "looks good" },
      ]);
      const ownKey = (JSON.parse(attachmentRefs) as Record<string, string>)["reviewer-note.txt"];
      expect(ownKey).toBeTruthy();

      // (b) The forged name points at the run's own upload, so only the name check can refuse it.
      const forged = await api.signalNodeRaw(run.id, gate.id, {
        decision: "approved",
        attachmentRefs: JSON.stringify({ [FORGED_NAME]: ownKey }),
      });
      expect(forged.status).toBe(400);
      expect(forged.body).toContain(NOT_PLAIN);
      expect(forged.body).not.toContain(FORGED_NAME);

      const afterRefusal = await api.getRun(run.id);
      expect(afterRefusal.nodeExecutions.find((ne) => ne.id === gate.id)?.status).toBe("awaiting_human");
      expect(afterRefusal.nodeExecutions.some((ne) => ne.label === "consume")).toBe(false);

      // (c) + (a) The refs the upload returned decide the gate; consume runs
      // --expect-input review_gate/reviewer-note.txt, so it completes only if the file arrived there.
      await api.signalNode(run.id, gate.id, { decision: "approved", attachmentRefs });

      const finished = await api.waitForRunStatus(run.id, ["completed", "failed", "blocked"], 240_000);
      expect(finished.nodeExecutions.find((ne) => ne.label === "consume")?.status).toBe("completed");
      expect(finished.status).toBe("completed");
    } finally {
      // Best-effort: a terminal run refuses cancel.
      await api.cancelRun(run.id).catch(() => {});
    }
  });

  test("(d) a run start naming an input by the same forged name is refused", async ({ api }) => {
    const template = await api.getTemplateByName(TEMPLATE);
    const uploaded = await api.uploadStagingAttachments([{ name: "reviewer-note.txt", content: "x" }]);
    const ownKey = (JSON.parse(uploaded.stagingRefs) as Record<string, string>)["reviewer-note.txt"];
    expect(ownKey).toBeTruthy();

    // Short prefix: a run name past 30 chars is stored truncated, so the absence check below
    // would pass even if a refused start had saved its run.
    const runName = uniqueName("e2e-gan-st");
    const res = await api.startRunRaw({
      graphTemplateId: template.id,
      name: runName,
      inputAttachmentRefs: JSON.stringify({ [FORGED_NAME]: ownKey }),
    });
    expect(res.status).toBe(400);
    expect(res.body).toContain(INPUT_REFS_REFUSED);
    expect(res.body).not.toContain(FORGED_NAME);

    const runs = await api.listRuns(undefined, runName);
    expect(runs.content).toHaveLength(0);
  });
});
