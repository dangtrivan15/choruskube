import { describe, it, expect } from "vitest";
import { ApiError } from "@/lib/api";
import { retryServerErrorOnce, retryTransientFailures } from "@/lib/queryRetry";

describe("retryServerErrorOnce", () => {
  it("retries a server error on the first failure", () => {
    expect(retryServerErrorOnce(0, new ApiError(500, null))).toBe(true);
  });

  it("gives up on the second failure", () => {
    expect(retryServerErrorOnce(1, new ApiError(500, null))).toBe(false);
  });

  it("never retries a client error", () => {
    expect(retryServerErrorOnce(0, new ApiError(403, null))).toBe(false);
  });

  it("retries a non-API error once", () => {
    expect(retryServerErrorOnce(0, new TypeError("network"))).toBe(true);
    expect(retryServerErrorOnce(1, new TypeError("network"))).toBe(false);
  });
});

describe("retryServerErrorOnce edges", () => {
  it.each([400, 499])("never retries %i", (status) => {
    expect(retryServerErrorOnce(0, new ApiError(status, null))).toBe(false);
  });

  it.each([399, 500, 600])("retries %i on the first failure", (status) => {
    expect(retryServerErrorOnce(0, new ApiError(status, null))).toBe(true);
  });
});

describe("retryTransientFailures", () => {
  it("retries a 404 up to three times", () => {
    expect(retryTransientFailures(0, new ApiError(404, null))).toBe(true);
    expect(retryTransientFailures(2, new ApiError(404, null))).toBe(true);
    expect(retryTransientFailures(3, new ApiError(404, null))).toBe(false);
  });

  it.each([400, 401, 403, 409, 429, 499])("never retries %i", (status) => {
    expect(retryTransientFailures(0, new ApiError(status, null))).toBe(false);
  });

  it("retries a 500 up to three times", () => {
    for (const n of [0, 1, 2]) expect(retryTransientFailures(n, new ApiError(500, null))).toBe(true);
    expect(retryTransientFailures(3, new ApiError(500, null))).toBe(false);
  });

  it("retries a non-API error, up to three times", () => {
    expect(retryTransientFailures(0, new TypeError("network"))).toBe(true);
    expect(retryTransientFailures(3, new TypeError("network"))).toBe(false);
  });
});
