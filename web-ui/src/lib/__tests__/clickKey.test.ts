import { afterEach, describe, expect, it } from "vitest";
import { newClickKey } from "../clickKey";

// The API refuses any other key shape with a 400.
const SERVER_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

describe("newClickKey", () => {
  const original = Object.getOwnPropertyDescriptor(crypto, "randomUUID");

  afterEach(() => {
    if (original) {
      Object.defineProperty(crypto, "randomUUID", original);
    }
  });

  it("returns a fresh key the API accepts on every call", () => {
    const first = newClickKey();
    const second = newClickKey();

    expect(first).toMatch(SERVER_PATTERN);
    expect(second).toMatch(SERVER_PATTERN);
    expect(first).not.toBe(second);
  });

  it("still returns fresh keys where crypto.randomUUID is missing, as over plain HTTP", () => {
    Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });

    const first = newClickKey();
    const second = newClickKey();

    expect(first).toMatch(SERVER_PATTERN);
    expect(first).toHaveLength(32);
    expect(first).not.toBe(second);
  });
});
