import { describe, it, expect } from "vitest";
import { ApiError, RefusedPathError } from "@/lib/api";
import { retryTransientFailures } from "@/lib/queryRetry";

describe("retryTransientFailures", () => {
  it.each([404, 500, 503])("retries %i once", (status) => {
    expect(retryTransientFailures(0, new ApiError(status, null))).toBe(true);
    expect(retryTransientFailures(1, new ApiError(status, null))).toBe(false);
  });

  it("retries a non-API error once", () => {
    expect(retryTransientFailures(0, new TypeError("network"))).toBe(true);
    expect(retryTransientFailures(1, new TypeError("network"))).toBe(false);
  });

  it.each([400, 401, 403, 409, 429, 499])("never retries %i", (status) => {
    expect(retryTransientFailures(0, new ApiError(status, null))).toBe(false);
  });

  it("never retries a path the client refused", () => {
    expect(retryTransientFailures(0, new RefusedPathError("x"))).toBe(false);
  });

  it.each([399, 600])("retries %i once, as it is outside the client-error range", (status) => {
    expect(retryTransientFailures(0, new ApiError(status, null))).toBe(true);
    expect(retryTransientFailures(1, new ApiError(status, null))).toBe(false);
  });
});
