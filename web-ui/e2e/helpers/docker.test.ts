import { describe, it, expect } from "vitest";
import { parseProbeOutput, probeInvocation, type AgentWorkload } from "./docker";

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

describe("probeInvocation", () => {
  const bearer = "5e3c2a1b0f9e8d7c6b5a49382716051f4e3d2c1b0a99887766554433221100ff";
  const node: AgentWorkload = {
    jobSecret: bearer,
    outputPath: "system/runs/r/n/out/",
    apiServerUrl: "http://worker:9090",
    container: "ck-agent-0001",
  };
  const ended = { image: "agent:e2e", network: "stack-net" };
  const requests = [
    { method: "GET", path: "/internal/runs/r/node-executions/n/valid-decisions", bearer },
    { method: "PUT", path: "/internal/runs/r/node-executions/n/status", bearer, body: '{"status":"running"}' },
  ];

  it("keeps the bearer out of docker's argv and puts it in the curl config on stdin, from the node's container", () => {
    for (const req of requests) {
      const { args, stdin } = probeInvocation(node, req);
      expect(args.slice(0, 6)).toEqual(["exec", "-i", "-u", "1000", "ck-agent-0001", "curl"]);
      expect(args.some((arg) => arg.includes(bearer))).toBe(false);
      expect(args).toEqual(expect.arrayContaining(["-K", "-", `http://worker:9090${req.path}`]));
      expect(stdin).toBe(`header = "Authorization: Bearer ${bearer}"\n`);
    }
  });

  it("does the same from a fresh container of the node's image on its network", () => {
    for (const req of requests) {
      const { args, stdin } = probeInvocation(node, req, ended);
      expect(args).toEqual(expect.arrayContaining(["run", "--rm", "-i", "--network", "stack-net", "agent:e2e"]));
      expect(args.some((arg) => arg.includes(bearer))).toBe(false);
      expect(stdin).toBe(`header = "Authorization: Bearer ${bearer}"\n`);
    }
  });

  it("escapes a quote or backslash in the bearer, so it cannot end curl's quoted header", () => {
    const { stdin } = probeInvocation(node, { method: "GET", path: "/x", bearer: 'a"b\\c' });
    expect(stdin).toBe('header = "Authorization: Bearer a\\"b\\\\c"\n');
  });
});
