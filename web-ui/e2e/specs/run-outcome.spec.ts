import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";

test.describe("Run outcome", () => {
  test("an end edge on blocked ends the run blocked, and its edge states say which end arrived", async ({
    api,
  }) => {
    test.setTimeout(240_000);
    const template = await api.getTemplateByName("e2e-blocked-end");
    const started = await api.startRun({
      graphTemplateId: template.id,
      name: uniqueName("e2e-blocked-end"),
    });
    const run = await api.waitForRunStatus(started.id, ["blocked", "completed", "failed"], 180_000);
    expect(run.status).toBe("blocked");
    expect(run.nodeExecutions.find((ne) => ne.label === "decide")?.decision).toBe("blocked");
    expect(run.nodeExecutions.some((ne) => ne.label === "end")).toBe(false);

    const edge = (condition: string) =>
      run.graphSnapshot!.edges.find((e) => e.condition === condition)!.template_edge_id;
    const state = (id: string) => run.edgeStates.find((s) => s.templateEdgeId === id)?.state;
    expect(state(edge("blocked"))).toBe("arrived");
    expect(state(edge("approved"))).toBe("wont_come");
  });
});
