import { describe, it, expect } from "vitest";
import { formatDuration, bottleneckRows } from "../analyticsFormat";
import type { BottleneckNode } from "@/lib/types";

function node(label: string, i = 0): BottleneckNode {
  return { label, avgDurationSeconds: 10 + i, p50DurationSeconds: 9, p95DurationSeconds: 30, sampleSize: 5 };
}

describe("analyticsFormat", () => {
  it("formats a duration in seconds, minutes or hours, and a missing one as a dash", () => {
    expect(formatDuration(null)).toBe("-");
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(90)).toBe("1.5m");
    expect(formatDuration(7200)).toBe("2.0h");
  });

  it("keeps the ten slowest nodes and names each in words", () => {
    const nodes = [node("approve_spec_and_plan"), ...Array.from({ length: 11 }, (_, i) => node(`node_${i}`, i + 1))];
    const rows = bottleneckRows(nodes);
    expect(rows).toHaveLength(10);
    expect(rows[0]).toEqual({ ...nodes[0], label: "Approve Spec And Plan" });
  });
});
