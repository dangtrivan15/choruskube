import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";
import { findWireMockRequests, headerOf } from "../helpers/wiremock";

test.describe("Claude call through the Worker", () => {
  test("an AI node's Claude Code call reaches the stub with the real token, never the stand-in", async ({
    api,
  }) => {
    test.setTimeout(420_000);

    const template = await api.getTemplateByName("e2e-claude-via-worker");
    const name = uniqueName("claude-via-worker");
    const run = await api.startRun({ graphTemplateId: template.id, name });

    const finished = await api.waitForRunStatus(run.id, ["completed", "failed"], 360_000);
    expect(finished.status).toBe("completed");
    const node = finished.nodeExecutions.find((ne) => ne.label === "ask_claude");
    expect(node?.status).toBe("completed");
    expect(node?.result ?? "").toContain("E2E_CLAUDE_VIA_WORKER_OK");

    // The journal is shared by every spec, but only this node's pod posts /v1/messages.
    const calls = await findWireMockRequests({ method: "POST", urlPathPattern: "/v1/messages" });
    expect(calls.length).toBeGreaterThanOrEqual(1);
    for (const call of calls) {
      expect(headerOf(call, "Authorization")).toBe("Bearer e2e-dummy-claude-token-not-real");
      expect(new URL(call.url, "http://wiremock").searchParams.get("beta")).toBe("true");
    }
  });
});
