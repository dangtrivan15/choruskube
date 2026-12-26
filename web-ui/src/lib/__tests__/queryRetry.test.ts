import { describe, it, expect } from "vitest";
import { ApiError } from "@/lib/api";
import { retryServerErrorOnce } from "@/lib/queryRetry";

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
