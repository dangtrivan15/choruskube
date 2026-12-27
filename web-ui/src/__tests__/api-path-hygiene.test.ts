import { describe, it, expect } from "vitest";
import path from "path";
import { findRawApiPaths, scanRawApiPaths } from "./api-path-hygiene";

describe("findRawApiPaths over the whole src/ tree", () => {
  it("is clean and scans more than 50 files", () => {
    const { findings, filesScanned } = findRawApiPaths([path.resolve(__dirname, "..")]);
    if (findings.length > 0) {
      const report = findings.map((f) => `${f.file}:${f.line} ${f.match}`).join("\n");
      throw new Error(`${findings.length} raw API paths:\n${report}`);
    }
    expect(findings).toHaveLength(0);
    expect(filesScanned).toBeGreaterThan(50);
  });
});

describe("scanRawApiPaths self-tests", () => {
  const file = "src/hooks/x.ts";

  it.each([
    ["api.get(`/runs/${id}`)"],
    ["api.get<PageResponse<Run>>(`/runs/${id}`)"],
    ["api.post(\n  `/runs/${id}/cancel`,\n  body)"],
  ])("flags %s", (source) => {
    expect(scanRawApiPaths(file, source)).toHaveLength(1);
  });

  it.each([["api.get(apiPath`/runs/${id}`)"], ['api.get("/runs")'], ["api.getPage(columnPath(kind))"]])(
    "leaves %s alone",
    (source) => {
      expect(scanRawApiPaths(file, source)).toEqual([]);
    },
  );
});
