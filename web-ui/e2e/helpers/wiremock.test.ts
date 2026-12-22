import { describe, it, expect, vi, afterEach } from "vitest";
import { addWireMockStub, findWireMockRequests, headerOf, removeWireMockStub } from "./wiremock";

describe("findWireMockRequests", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // WireMock's `/requests/find` answers with flat LoggedRequest objects — url/method/headers
  // sit at the top level, unlike `/requests` (all serve events), which nests the same fields
  // under a `request` key. Reading a nested `.request` here previously left every `headers`
  // lookup empty, which made `headerOf` always report `undefined` with no parse error to surface it.
  it("reads url, method, headers and body from the top level of each entry", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          requests: [
            {
              url: "/repos/e2e-test/mock-repo/git/refs/heads/choruskube-run-abc",
              method: "DELETE",
              headers: { "User-Agent": "choruskube-worker", Authorization: "Bearer t" },
              body: '{"repositories":["mock-repo"]}',
            },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const [req] = await findWireMockRequests({ method: "DELETE", url: "/anything" });

    expect(req.url).toBe("/repos/e2e-test/mock-repo/git/refs/heads/choruskube-run-abc");
    expect(req.method).toBe("DELETE");
    expect(headerOf(req, "User-Agent")).toBe("choruskube-worker");
    expect(headerOf(req, "user-agent")).toBe("choruskube-worker");
    expect(req.body).toBe('{"repositories":["mock-repo"]}');
  });

  it("defaults body to an empty string when the entry carries none", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ requests: [{ url: "/x", method: "GET", headers: {} }] }),
          { status: 200 },
        ),
      ),
    );

    const [req] = await findWireMockRequests({ method: "GET", url: "/x" });

    expect(req.body).toBe("");
  });

  it("answers an empty array when WireMock has no matching requests logged", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({}), { status: 200 })),
    );

    expect(await findWireMockRequests({ method: "GET", url: "/nope" })).toEqual([]);
  });

  it("throws when WireMock's admin API rejects the query", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 500 })),
    );

    await expect(findWireMockRequests({ method: "GET", url: "/x" })).rejects.toThrow(/HTTP 500/);
  });

  it("translates bodyContains into WireMock's bodyPatterns query shape", async () => {
    // Typed to match global fetch's own signature: an untyped () => ... arrow leaves
    // `.mock.calls[0]` inferred as the empty tuple `[]`, so destructuring its second
    // element (`init`) fails to compile.
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ requests: [] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await findWireMockRequests({
      method: "POST",
      urlPathPattern: "/repos/[^/]+/[^/]+/issues",
      bodyContains: "choruskube-task:abc",
    });

    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init!.body as string)).toEqual({
      method: "POST",
      urlPathPattern: "/repos/[^/]+/[^/]+/issues",
      bodyPatterns: [{ contains: "choruskube-task:abc" }],
    });
  });
});

describe("headerOf", () => {
  it("returns undefined for a header the request never carried", () => {
    expect(headerOf({ url: "", method: "GET", headers: {}, body: "" }, "User-Agent")).toBeUndefined();
  });
});

describe("addWireMockStub", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("addWireMockStub posts the mapping and returns its id", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ id: "3f1c0b8e-0000-4000-8000-000000000001", request: {} }), { status: 201 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const mapping = { priority: 1, request: { method: "GET", url: "/x" }, response: { status: 200, body: "[]" } };

    const id = await addWireMockStub(mapping);

    expect(id).toBe("3f1c0b8e-0000-4000-8000-000000000001");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/__admin\/mappings$/);
    expect(init!.method).toBe("POST");
    expect(JSON.parse(init!.body as string)).toEqual(mapping);
  });

  it("throws when WireMock refuses the mapping", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 422 })));

    await expect(addWireMockStub({})).rejects.toThrow(/HTTP 422/);
  });
});

describe("removeWireMockStub", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("removeWireMockStub deletes by id", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response("", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await removeWireMockStub("3f1c0b8e-0000-4000-8000-000000000001");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/__admin\/mappings\/3f1c0b8e-0000-4000-8000-000000000001$/);
    expect(init!.method).toBe("DELETE");
  });

  it("throws when WireMock has no such mapping", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })));

    await expect(removeWireMockStub("nope")).rejects.toThrow(/HTTP 404/);
  });
});
