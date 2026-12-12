import { describe, it, expect } from "vitest";
import { parseProbeOutput } from "./docker";

describe("parseProbeOutput", () => {
  it("splits curl's body from the status it appended on its own last line", () => {
    expect(parseProbeOutput('{"url":"https://store.invalid/x","budgetBytes":5}\n200')).toEqual({
      status: 200,
      json: { url: "https://store.invalid/x", budgetBytes: 5 },
    });
  });

  it("keeps a body that spans several lines whole", () => {
    expect(parseProbeOutput('{\n  "error": "Run is closed"\n}\n409')).toEqual({
      status: 409,
      json: { error: "Run is closed" },
    });
  });

  it("tolerates an empty body", () => {
    expect(parseProbeOutput("\n401")).toEqual({ status: 401, json: {} });
  });

  it("reads a body that is not a JSON object as an empty one", () => {
    expect(parseProbeOutput("upstream unreachable\n502")).toEqual({ status: 502, json: {} });
    expect(parseProbeOutput('["a"]\n200')).toEqual({ status: 200, json: {} });
    expect(parseProbeOutput("null\n200")).toEqual({ status: 200, json: {} });
  });

  it("throws without echoing the output when no status ends it", () => {
    for (const output of ["", "body-without-status", '{"token":"abc"}\n', "\n000"]) {
      expect(() => parseProbeOutput(output)).toThrow(/^probe: curl printed no HTTP status$/);
    }
  });
});
