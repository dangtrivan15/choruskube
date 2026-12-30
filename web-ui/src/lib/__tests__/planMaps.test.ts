import { describe, expect, it } from "vitest";
import { MAPS_ARTIFACT, parsePlanMaps } from "@/lib/planMaps";

const file = (path: string, content: string) => ({ path, content });

describe("parsePlanMaps", () => {
  it("names the artifact the Plan node writes", () => {
    expect(MAPS_ARTIFACT).toBe("maps.json");
  });

  it("reads every repo in document order with its files and notes unchanged", () => {
    const doc = {
      repos: {
        "repo-b": {
          before: [file("archcanvas/main.yaml", "nodes: []\n")],
          after: [file("archcanvas/main.yaml", "nodes:\n  - id: web\n"), file("archcanvas/web.yaml", "x\r\n")],
          notes: [{ address: "main:web", why: "① the entry point" }],
        },
        "repo-a": {
          before: [file("archcanvas/main.yaml", "a")],
          after: [file("archcanvas/main.yaml", "b")],
          notes: [],
        },
      },
    };

    expect(parsePlanMaps(JSON.stringify(doc))).toEqual({
      ok: true,
      repos: [
        { repo: "repo-b", ...doc.repos["repo-b"] },
        { repo: "repo-a", ...doc.repos["repo-a"] },
      ],
    });
  });

  it("treats missing notes as none", () => {
    const result = parsePlanMaps(JSON.stringify({ repos: { r: { before: [], after: [] } } }));

    expect(result).toEqual({ ok: true, repos: [{ repo: "r", before: [], after: [], notes: [] }] });
  });

  it("reads an empty repos object as no repos", () => {
    expect(parsePlanMaps('{"repos": {}}')).toEqual({ ok: true, repos: [] });
  });

  it("ignores keys it does not know", () => {
    const result = parsePlanMaps(
      JSON.stringify({ version: 2, repos: { r: { before: [], after: [], notes: [], extra: true } } }),
    );

    expect(result).toEqual({ ok: true, repos: [{ repo: "r", before: [], after: [], notes: [] }] });
  });

  it.each([
    ["not JSON", "{\"repos\": {", /not JSON/],
    ["no repos", "{}", /repos/],
    ["repos is a list", '{"repos": []}', /repos/],
    ["a repo that is not an object", '{"repos": {"r": 1}}', /"r"/],
    ["before missing", '{"repos": {"r": {"after": []}}}', /"r".*before/],
    ["a file without content", '{"repos": {"r": {"before": [{"path": "archcanvas/main.yaml"}], "after": []}}}', /"r".*before/],
    ["a file whose path is not a string", '{"repos": {"r": {"before": [], "after": [{"path": 1, "content": ""}]}}}', /"r".*after/],
    ["notes that are not a list", '{"repos": {"r": {"before": [], "after": [], "notes": {}}}}', /"r".*notes/],
    ["a note without why", '{"repos": {"r": {"before": [], "after": [], "notes": [{"address": "main:a"}]}}}', /"r".*notes/],
  ])("refuses %s, saying where", (_case, text, message) => {
    const result = parsePlanMaps(text);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(message);
  });
});
