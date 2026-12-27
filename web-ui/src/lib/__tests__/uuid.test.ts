import { describe, it, expect } from "vitest";
import { isUuid } from "@/lib/uuid";

describe("isUuid", () => {
  it("accepts a UUID in either case", () => {
    expect(isUuid("11111111-1111-4111-8111-111111111111")).toBe(true);
    expect(isUuid("ABCDEF12-1111-4111-8111-111111111111")).toBe(true);
  });

  it.each([null, undefined, "", "epic-1", "../runs/x", "11111111-1111-4111-8111-111111111111/x", " 11111111-1111-4111-8111-111111111111"])(
    "rejects %s",
    (value) => expect(isUuid(value)).toBe(false),
  );
});
