import type { PaginationParams } from "./types";
import { config } from "@/config";
import { getToken } from "@/lib/oidc";
import { getImpersonation } from "@/lib/impersonation";

const BASE_URL = config.apiBaseUrl;

export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, body: unknown) {
    super(`API error ${status}`);
    this.status = status;
    this.body = body;
  }
}

/**
 * A path the client will not send. It is an ApiError with status 404 on purpose: a refused path names no
 * resource, so every not-found branch must take it unchanged.
 */
export class RefusedPathError extends ApiError {
  constructor(reason: string) {
    super(404, null);
    this.name = "RefusedPathError";
    this.message = reason;
  }
}

/**
 * Human-readable message from a failed api call. GlobalExceptionHandler sends a plain-string body
 * for 4xx (Conflict/BadRequest/NotFound/Forbidden) and a JSON object for validation/quota errors,
 * so surface the string directly, its {@code message} field, or — for a {@code ValidationResponse}
 * body (e.g. approve-time roadmap-proposal rejection) — its {@code errors[]} reasons joined into one
 * line, else the caller's fallback.
 */
export function apiErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    if (typeof err.body === "string" && err.body.trim()) return err.body;
    if (err.body && typeof err.body === "object" && "message" in err.body) {
      const message = (err.body as { message?: unknown }).message;
      if (typeof message === "string" && message.trim()) return message;
    }
    if (err.body && typeof err.body === "object" && "errors" in err.body) {
      const errors = (err.body as { errors?: unknown }).errors;
      if (Array.isArray(errors) && errors.length > 0 && errors.every((e) => typeof e === "string")) {
        return (errors as string[]).join("; ");
      }
    }
  }
  return fallback;
}

function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  // Platform-admin "Manage as": re-scope the request to the impersonated org.
  // Backend rejects the header (403) if the caller is not a platform admin.
  const impersonation = getImpersonation();
  if (impersonation) {
    headers["X-Impersonate-Org-Id"] = impersonation.orgId;
  }
  return headers;
}

// Backend error bodies are mixed shape: GlobalExceptionHandler returns plain strings for
// Conflict/BadRequest/NotFound/Forbidden, and JSON objects for QuotaExceededResponse /
// ValidationResponse. Read once as text, opportunistically parse as JSON, and fall back to
// the raw string so callers can surface a useful message either way. (Before: res.json() on
// a plain-text 409 threw and we silently dropped the backend's explanation to null.)
async function readErrorBody(res: Response): Promise<unknown> {
  let text: string;
  try {
    text = await res.text();
  } catch {
    return null;
  }
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const url = `${BASE_URL}${path}`;
  const headers: Record<string, string> = { ...authHeaders() };
  if (body) headers["Content-Type"] = "application/json";
  const res = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    throw new ApiError(res.status, await readErrorBody(res));
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

async function postForm<T>(path: string, formData: FormData): Promise<T> {
  const url = `${BASE_URL}${path}`;
  const headers: Record<string, string> = { ...authHeaders() }; // no Content-Type — browser sets it with boundary
  const res = await fetch(url, { method: "POST", headers, body: formData });
  if (!res.ok) throw new ApiError(res.status, await readErrorBody(res));
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

async function requestText(path: string): Promise<string> {
  const url = `${BASE_URL}${path}`;
  const res = await fetch(url, { method: "GET", headers: authHeaders() });
  if (!res.ok) {
    throw new ApiError(res.status, await readErrorBody(res));
  }
  return res.text();
}

function buildPageParams(params?: PaginationParams): string {
  if (!params) return "";
  const parts: string[] = [];
  if (params.page != null) parts.push(`page=${params.page}`);
  if (params.size != null) parts.push(`size=${params.size}`);
  for (const sort of [params.sort ?? []].flat()) {
    parts.push(`sort=${sort.field},${sort.direction}`);
  }
  return parts.length > 0 ? parts.join("&") : "";
}

function appendParams(path: string, extra: string): string {
  if (!extra) return path;
  return path.includes("?") ? `${path}&${extra}` : `${path}?${extra}`;
}

/**
 * Tagged template for API paths. A proxy or server in front of the API decodes %2F, resolves dot segments
 * and strips ";…", so in the path part a value may not contain "/" or ";", and a segment holding a value
 * may not be "", "." or "..". A value after "?" or "#" is only encoded.
 */
export function apiPath(strings: TemplateStringsArray, ...values: ReadonlyArray<string | number>): string {
  let out = "";
  let inPath = true;
  let segment = "";
  let hasValue = false;
  const endSegment = () => {
    if (hasValue && (segment === "" || segment === "." || segment === "..")) {
      throw new RefusedPathError(`Refusing API path segment "${segment}"`);
    }
    segment = "";
    hasValue = false;
  };
  strings.forEach((literal, i) => {
    for (const ch of literal) {
      if (inPath && (ch === "?" || ch === "#")) {
        endSegment();
        inPath = false;
      } else if (inPath && ch === "/") {
        endSegment();
      } else if (inPath) {
        segment += ch;
      }
      out += ch;
    }
    if (i >= values.length) return;
    const text = String(values[i]);
    if (inPath && /[/;]/.test(text)) throw new RefusedPathError("Refusing API path value containing \"/\" or \";\"");
    const encoded = encodeURIComponent(text);
    if (inPath) {
      segment += encoded;
      hasValue = true;
    }
    out += encoded;
  });
  if (inPath) endSegment();
  return out;
}

/**
 * Encode an artifact path for use in a URL. Each "/" remains a path separator and special chars within
 * each segment are percent-encoded. Empty segments are dropped, since the API rejects "//". "." and ".." are resolved here, because the browser would otherwise
 * resolve them and leave the artifacts route; a path that climbs above its root is refused.
 */
export function encodeArtifactPath(filename: string): string {
  const kept: string[] = [];
  for (const segment of filename.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (kept.length === 0) throw new RefusedPathError(`Refusing artifact path "${filename}"`);
      kept.pop();
    } else {
      kept.push(segment);
    }
  }
  if (kept.length === 0) throw new RefusedPathError(`Refusing artifact path "${filename}"`);
  return kept.map(encodeURIComponent).join("/");
}

/** Absolute URL for an artifact file (for <img src> etc.), or null for a path the client refuses. */
export function artifactUrl(runId: string, execId: string, filename: string): string | null {
  try {
    return BASE_URL + apiPath`/runs/${runId}/node-executions/${execId}/artifacts/` + encodeArtifactPath(filename);
  } catch (e) {
    if (e instanceof RefusedPathError) return null;
    throw e;
  }
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  getPage: <T>(path: string, pagination?: PaginationParams) =>
    request<T>("GET", appendParams(path, buildPageParams(pagination))),
  getText: (path: string) => requestText(path),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body),
  postForm: <T>(path: string, body: FormData) => postForm<T>(path, body),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, body),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, body),
  delete: (path: string) => request<void>("DELETE", path),
};
