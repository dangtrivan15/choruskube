import { describe, it, expect } from "vitest";
import { ApiError } from "@/lib/api";
import { newClickKey, retryLostDecision } from "@/lib/clickKey";

describe("newClickKey", () => {
  it("makes a key the server accepts", () => {
    // SignalRequest#clickKey: at most 100 characters of [A-Za-z0-9_-].
    expect(newClickKey()).toMatch(/^[A-Za-z0-9_-]{1,100}$/);
  });

  it("makes a different key each time", () => {
    const keys = new Set(Array.from({ length: 50 }, () => newClickKey()));
    expect(keys.size).toBe(50);
  });
});

describe("retryLostDecision", () => {
  it("retries once when the request never got an answer", () => {
    const lost = new TypeError("Failed to fetch");
    expect(retryLostDecision(0, lost)).toBe(true);
    expect(retryLostDecision(1, lost)).toBe(false);
  });

  it("retries once when a proxy answered in the server's place", () => {
    expect(retryLostDecision(0, new ApiError(502, null))).toBe(true);
    expect(retryLostDecision(0, new ApiError(504, null))).toBe(true);
  });

  it("never retries an answer from the server", () => {
    for (const status of [400, 403, 409, 500, 503]) {
      expect(retryLostDecision(0, new ApiError(status, "no"))).toBe(false);
    }
  });

  it("never retries a failure of its own", () => {
    expect(retryLostDecision(0, new Error("Upload failed"))).toBe(false);
  });
});
