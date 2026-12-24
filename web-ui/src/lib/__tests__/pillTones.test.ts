import { describe, it, expect } from "vitest";
import { PILL_TONE_CLASSES } from "../pillTones";
import { STATUS_TONE_CLASSES, type StatusTone } from "../statusColors";

describe("PILL_TONE_CLASSES status tones", () => {
  it.each(Object.keys(STATUS_TONE_CLASSES) as StatusTone[])("%s matches the status recipe", (tone) => {
    expect(PILL_TONE_CLASSES[tone].tint).toBe(STATUS_TONE_CLASSES[tone].tint);
    expect(PILL_TONE_CLASSES[tone].mark).toBe(STATUS_TONE_CLASSES[tone].text);
  });
});
