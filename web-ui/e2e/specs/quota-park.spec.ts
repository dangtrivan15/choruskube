import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";

test.describe("Quota park on the mock runtime", () => {
  test("a node that hits quota parks, resumes as a new iteration with its session, and completes", async ({
    api,
  }) => {
    test.setTimeout(240_000);

    const template = await api.getTemplateByName("e2e-quota-park");
    const run = await api.startRun({ graphTemplateId: template.id, name: uniqueName("quota-park") });

    const finished = await api.waitForRunStatus(run.id, ["completed", "failed"], 180_000);
    expect(finished.status).toBe("completed");

    const executions = finished.nodeExecutions
      .filter((ne) => ne.label === "park_then_resume")
      .sort((a, b) => a.iteration - b.iteration);
    expect(executions).toHaveLength(2);
    const [parked, resumed] = executions;
    // The park retires the first execution; the resume is a fresh iteration of the same node.
    expect(parked.status).toBe("invalidated");
    expect(resumed.status).toBe("completed");

    const parkedLogs = await api.getNodeLogs(run.id, parked.id);
    expect(parkedLogs.map((l) => l.message).join("\n")).toContain("Model quota exhausted");

    // The mock only answers "Resumed mock session" when the parked session file was uploaded
    // under session/ and imported into the resumed execution.
    expect(resumed.result ?? "").toContain("Resumed mock session mock-session-");
  });
});
