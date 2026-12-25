import { describe, it, expect, vi, afterEach } from "vitest";
import { TestApiClient, uniqueName } from "./api-client";

// `uniqueName` normally derives its worker index from Playwright's own
// `test.info().parallelIndex`, which is unavailable here — this suite runs under
// Vitest, not a live Playwright test run. Every call below passes the index
// explicitly, exercising the same code path `uniqueName` uses internally once the
// index is known, without needing a running Playwright test.
describe("uniqueName", () => {
  it("puts each worker's index in the name, so two workers can never produce the same one", () => {
    // Asserted on the worker segment rather than on Set size: the module-global
    // per-call counter alone makes every name in a loop distinct, so a size check
    // would still pass if the worker index were dropped from the format entirely.
    // The worker segment is the part that actually separates concurrent workers.
    const segments = [0, 1, 2, 3, 4, 5, 6, 7].map((worker) => {
      const name = uniqueName("epic", worker);
      expect(name).toContain(`-w${worker}-`);
      return `-w${worker}-`;
    });
    expect(new Set(segments).size).toBe(8);
  });

  it("repeated calls from the same worker are distinguishable, not colliding", () => {
    // A spec may call uniqueName more than once from the same worker to mint
    // several distinct resource names — those calls must not collide.
    const first = uniqueName("run", 2);
    const second = uniqueName("run", 2);
    expect(first).not.toBe(second);
  });

  it("keeps the worker component stable across repeated calls from the same worker", () => {
    // Only the trailing per-call suffix varies, so multiple names minted by one
    // worker stay correlatable back to it when reading logs or the database.
    const a = uniqueName("story", 3);
    const b = uniqueName("story", 3);
    expect(a).toContain("-w3-");
    expect(b).toContain("-w3-");
  });

  it("includes the prefix verbatim so failures remain readable", () => {
    const name = uniqueName("My Readable Prefix", 0);
    expect(name.startsWith("My Readable Prefix")).toBe(true);
  });
});

describe("TestApiClient.getGateStamps", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the run's gate stamps from the gate-stamps endpoint", async () => {
    const stamps = [{ id: "stamp-1", status: "consumed", recheckRounds: 1 }];
    const fetchMock = vi.fn(async (url: string) =>
      url.includes("/openid-connect/token")
        ? new Response("", { status: 401 })
        : new Response(JSON.stringify(stamps), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = new TestApiClient("http://api.test", "http://auth.test");
    const result = await client.getGateStamps("run-1");

    expect(result).toEqual(stamps);
    expect(fetchMock).toHaveBeenCalledWith("http://api.test/api/v1/runs/run-1/gate-stamps", expect.anything());
  });
});

describe("TestApiClient Story spec helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  type Route = (url: string, init?: RequestInit) => Response | undefined;

  /** Stubs fetch with the first route that answers each request; the token endpoint is refused. */
  function stubFetch(...routes: Route[]) {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/openid-connect/token")) return new Response("", { status: 401 });
      for (const route of routes) {
        const res = route(url, init);
        if (res) return res;
      }
      throw new Error(`unexpected ${init?.method ?? "GET"} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  /** Answers successive calls to one URL from `responses`, repeating the last. */
  function sequence(urlEnd: string, method: string, responses: (() => Response)[]): Route {
    let call = 0;
    return (url, init) => {
      if (!url.endsWith(urlEnd) || (init?.method ?? "GET") !== method) return undefined;
      return responses[Math.min(call++, responses.length - 1)]();
    };
  }

  it("reads a missing spec as null", async () => {
    stubFetch(sequence("/api/v1/stories/s-1/spec", "GET", [() => new Response("not found", { status: 404 })]));

    const client = new TestApiClient("http://api.test", "http://auth.test");

    expect(await client.getStorySpec("s-1")).toBeNull();
  });

  const gate = (label: string, status = "awaiting_human") => ({ id: `gate-${label}`, label, status, iteration: 1 });
  const storyRun = (status: string, ...gates: ReturnType<typeof gate>[]) => ({
    id: "run-1",
    status,
    nodeExecutions: gates,
  });
  const signalBodies = (fetchMock: ReturnType<typeof stubFetch>) =>
    fetchMock.mock.calls
      .filter(([url]) => url.endsWith("/signal"))
      .map(([url, init]) => [url, JSON.parse(String(init?.body))]);

  it("runStoryToFinalApproval approves the plan then waits at final approval", async () => {
    const fetchMock = stubFetch(
      sequence("/api/v1/stories/s-1/run", "POST", [() => json({ id: "run-1" }, 201)]),
      sequence("/api/v1/runs/run-1", "GET", [
        () => json(storyRun("running")),
        () => json(storyRun("awaiting_human", gate("approve_plan"))),
        () => json(storyRun("awaiting_human", gate("final_approval"))),
        () => json(storyRun("awaiting_human", gate("final_approval"))),
      ]),
      sequence("/api/v1/runs/run-1/nodes/gate-approve_plan/signal", "POST", [() => new Response("", { status: 200 })]),
    );

    const client = new TestApiClient("http://api.test", "http://auth.test");
    const result = await client.runStoryToFinalApproval("s-1", { planGateMs: 5_000, finalGateMs: 5_000 });

    expect(result.id).toBe("run-1");
    expect(signalBodies(fetchMock)).toEqual([
      ["http://api.test/api/v1/runs/run-1/nodes/gate-approve_plan/signal", { decision: "approved" }],
    ]);
  });

  it("runStoryToFinalApproval joins the Story's open run when starting is refused", async () => {
    const fetchMock = stubFetch(
      sequence("/api/v1/stories/s-1/run", "POST", [() => new Response("open run", { status: 409 })]),
      sequence("/api/v1/stories/s-1", "GET", [() => json({ id: "s-1", latestRun: { id: "run-1", status: "running" } })]),
      sequence("/api/v1/runs/run-1", "GET", [
        () => json(storyRun("awaiting_human", gate("approve_plan"))),
        () => json(storyRun("awaiting_human", gate("final_approval"))),
      ]),
      sequence("/api/v1/runs/run-1/nodes/gate-approve_plan/signal", "POST", [() => new Response("", { status: 200 })]),
    );

    const client = new TestApiClient("http://api.test", "http://auth.test");
    await client.runStoryToFinalApproval("s-1", { planGateMs: 5_000, finalGateMs: 5_000 });

    expect(signalBodies(fetchMock)).toHaveLength(1);
  });

  it("runStoryToFinalApproval rethrows a refused start when the Story's last run has ended", async () => {
    stubFetch(
      sequence("/api/v1/stories/s-1/run", "POST", [() => new Response("nothing to run", { status: 409 })]),
      sequence("/api/v1/stories/s-1", "GET", [() => json({ id: "s-1", latestRun: { id: "run-0", status: "completed" } })]),
    );

    const client = new TestApiClient("http://api.test", "http://auth.test");

    await expect(client.runStoryToFinalApproval("s-1")).rejects.toThrow(/409: nothing to run/);
  });

  it("finishStoryRun approves final approval and waits for completed", async () => {
    const fetchMock = stubFetch(
      sequence("/api/v1/runs/run-1", "GET", [
        () => json(storyRun("awaiting_human", gate("final_approval"))),
        () => json(storyRun("running", gate("final_approval", "completed"))),
        () => json(storyRun("completed", gate("final_approval", "completed"))),
      ]),
      sequence("/api/v1/runs/run-1/nodes/gate-final_approval/signal", "POST", [() => new Response("", { status: 200 })]),
    );

    const client = new TestApiClient("http://api.test", "http://auth.test");
    await client.finishStoryRun("run-1");

    expect(signalBodies(fetchMock)).toEqual([
      ["http://api.test/api/v1/runs/run-1/nodes/gate-final_approval/signal", { decision: "approved" }],
    ]);
  });
});

describe("TestApiClient.expireRunArtifacts", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubExpire(response: () => Response) {
    const fetchMock = vi.fn(async (url: string) =>
      url.includes("/openid-connect/token") ? new Response("", { status: 401 }) : response(),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("posts to the e2e retention route and resolves on 204", async () => {
    const fetchMock = stubExpire(() => new Response(null, { status: 204 }));

    const client = new TestApiClient("http://api.test", "http://auth.test");
    await expect(client.expireRunArtifacts("run-1")).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledWith(
      "http://api.test/api/v1/e2e/runs/run-1/expire-artifacts",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("throws when retention refuses the run, so the spec fails loudly", async () => {
    stubExpire(() => new Response("run is still open", { status: 409 }));

    const client = new TestApiClient("http://api.test", "http://auth.test");

    await expect(client.expireRunArtifacts("run-1")).rejects.toThrow(/409: run is still open/);
  });
});

describe("TestApiClient.listDocs", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the docs index from the API's docs endpoint", async () => {
    const docs = [{ slug: "getting-started", title: "Getting Started", order: 1 }];
    const fetchMock = vi.fn(async (url: string) =>
      url.includes("/openid-connect/token")
        ? new Response("", { status: 401 })
        : new Response(JSON.stringify(docs), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const client = new TestApiClient("http://api.test", "http://auth.test");
    const result = await client.listDocs();

    expect(result).toEqual(docs);
    expect(fetchMock).toHaveBeenCalledWith("http://api.test/api/v1/docs", expect.anything());
  });
});
