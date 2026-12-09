import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";
import { findWireMockRequests, headerOf } from "../helpers/wiremock";

const CLAUDE_REPO_URL = "https://github.com/e2e-test/claude-repo";

test.describe("Claude call through the Worker", () => {
  test("an AI node's Claude Code call reaches the stub with the real token, never the stand-in", async ({
    api,
  }) => {
    test.setTimeout(420_000);

    const template = await api.getTemplateByName("e2e-claude-via-worker");
    const name = uniqueName("claude-via-worker");
    // The e2e default runtime is the mock; this seeded project is the one that selects Claude Code.
    const repo = (await api.listGitRepos()).content.find((r) => r.url === CLAUDE_REPO_URL);
    expect(repo?.runtime).toBe("claude-code");
    const run = await api.startRun({
      graphTemplateId: template.id,
      name,
      inputs: { git_repo_id: repo!.id },
    });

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
