/**
 * wiremock — reads WireMock's own request journal, the only way an E2E spec can tell which
 * component made a GitHub call: the bearer token is the same whichever component holds the
 * credential, but only the Worker's requests carry its fixed `User-Agent: choruskube-worker`
 * (see worker/github/client.go).
 */

const DEFAULT_WIREMOCK_URL = "http://localhost:28085";

function wireMockUrl(): string {
  return process.env.E2E_WIREMOCK_URL ?? DEFAULT_WIREMOCK_URL;
}

export interface WireMockLoggedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  /** The raw request body, `""` for a request that carried none (e.g. a GET). */
  body: string;
}

// `/requests/find`'s entries are flat LoggedRequest objects (url/method/headers/body at the top
// level) — unlike `/requests` (all serve events), which nests the same fields under a `request`
// key. Reading a nested `.request` here silently made every `headers` lookup empty.
interface WireMockFindRequestsResponse {
  requests?: { url?: string; method?: string; headers?: Record<string, string>; body?: string }[];
}

/**
 * Queries WireMock's `/__admin/requests/find` with filter (a method plus `url`, `urlPattern`
 * or `urlPathPattern`, and optionally `bodyContains` to match on a request body substring —
 * e.g. a task's hidden issue key), returning the matching requests in the shape this helper's
 * callers assert on.
 */
export async function findWireMockRequests(filter: {
  method: string;
  url?: string;
  urlPattern?: string;
  urlPathPattern?: string;
  bodyContains?: string;
}): Promise<WireMockLoggedRequest[]> {
  const { bodyContains, ...rest } = filter;
  const query = {
    ...rest,
    ...(bodyContains !== undefined ? { bodyPatterns: [{ contains: bodyContains }] } : {}),
  };
  const res = await fetch(`${wireMockUrl()}/__admin/requests/find`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(query),
  });
  if (!res.ok) {
    throw new Error(`WireMock request journal query failed: HTTP ${res.status}`);
  }
  const body = (await res.json()) as WireMockFindRequestsResponse;
  return (body.requests ?? []).map((r) => ({
    url: r.url ?? "",
    method: r.method ?? "",
    headers: r.headers ?? {},
    body: r.body ?? "",
  }));
}

/**
 * Adds one stub mapping (WireMock's own mapping JSON) and returns its id, for
 * `removeWireMockStub`. A stub outlives the spec that added it, so remove it in a `finally`;
 * give it a URL only this spec's run can request, since every other spec shares the server.
 */
export async function addWireMockStub(mapping: object): Promise<string> {
  const res = await fetch(`${wireMockUrl()}/__admin/mappings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(mapping),
  });
  if (!res.ok) {
    throw new Error(`WireMock stub creation failed: HTTP ${res.status}`);
  }
  const body = (await res.json()) as { id?: string };
  if (!body.id) {
    throw new Error("WireMock answered a created stub without its id");
  }
  return body.id;
}

/** Removes a stub `addWireMockStub` added. */
export async function removeWireMockStub(id: string): Promise<void> {
  const res = await fetch(`${wireMockUrl()}/__admin/mappings/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok) {
    throw new Error(`WireMock stub removal failed: HTTP ${res.status}`);
  }
}

/** Case-insensitive header lookup: HTTP header names are case-insensitive, but WireMock's
 * journal keys them as they arrived on the wire. */
export function headerOf(req: WireMockLoggedRequest, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(req.headers)) {
    if (key.toLowerCase() === lower) {
      return value;
    }
  }
  return undefined;
}
