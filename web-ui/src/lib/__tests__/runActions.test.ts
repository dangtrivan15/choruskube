import { describe, it, expect } from "vitest";
import { canCancelRun, canPauseRun, primaryRunAction, retryTarget, reviewTarget } from "../runActions";
import type { NodeExecutionResponse, RunResponse } from "@/lib/types";

function exec(templateNodeId: string, status: string, iteration = 1): NodeExecutionResponse {
  return {
    id: `exec-${templateNodeId}-${iteration}`,
    templateNodeId,
    status,
    result: null,
    decision: null,
    podName: null,
    iteration,
    startedAt: null,
    completedAt: null,
    errorMessage: null,
    graphVersion: 1,
    artifactRefs: "{}",
    label: null,
    loopGroup: null,
    reviewerType: null,
    traversedEdgeIds: null,
    requiredArtifacts: null,
    candidateBreakdown: null,
  };
}

function makeRun(status: string, nodeExecutions: NodeExecutionResponse[] = []): RunResponse {
  return {
    id: "run-1",
    graphTemplateId: "tpl-1",
    templateName: "Test",
    name: null,
    status,
    externalRunId: "ext-1",
    graphVersion: 1,
    graphSnapshot: {
      nodes: ["build_it", "review_gate", "other_gate"].map((id) => ({
        template_node_id: id,
        label: id,
        executor_type: "ai",
        is_entrypoint: false,
      })),
      edges: [],
    },
    startedAt: null,
    completedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    nodeExecutions,
    pullRequests: [],
    promptText: null,
    task: null,
    autopilotId: null,
    storySpecVersion: null,
    artifactsExpiredAt: null,
    softwareProject: null,
  };
}

const FAILED = [exec("build_it", "failed")];
const WAITING = [exec("review_gate", "awaiting_human")];

describe("primaryRunAction", () => {
  it("awaiting_retry retries the failed node", () => {
    expect(primaryRunAction(makeRun("awaiting_retry", FAILED))).toEqual({
      kind: "retry",
      target: { nodeId: "build_it", nodeExecId: "exec-build_it-1", label: "Build It" },
    });
  });

  it("paused resumes", () => {
    expect(primaryRunAction(makeRun("paused"))).toEqual({ kind: "resume" });
  });

  it("awaiting_human reviews the waiting gate", () => {
    expect(primaryRunAction(makeRun("awaiting_human", WAITING))).toEqual({
      kind: "review",
      target: { nodeId: "review_gate", label: "Review Gate" },
    });
  });

  it.each(["running", "pending", "completed", "failed", "cancelled", "blocked"])("%s has no primary action", (status) => {
    expect(primaryRunAction(makeRun(status, [...FAILED, ...WAITING]))).toBeNull();
  });

  it("awaiting_retry without a failed node has none", () => {
    expect(primaryRunAction(makeRun("awaiting_retry"))).toBeNull();
  });
});

describe("retryTarget", () => {
  it("is the failed node's latest iteration", () => {
    const run = makeRun("awaiting_retry", [exec("build_it", "failed", 1), exec("build_it", "failed", 2)]);
    expect(retryTarget(run)?.nodeExecId).toBe("exec-build_it-2");
  });

  it("with a waiting gate and a failed node, targets the failed node", () => {
    const run = makeRun("awaiting_retry", [...WAITING, ...FAILED]);
    expect(retryTarget(run)?.nodeId).toBe("build_it");
  });

  it("is absent unless the run is awaiting retry", () => {
    expect(retryTarget(makeRun("running", FAILED))).toBeNull();
    expect(retryTarget(makeRun("failed", FAILED))).toBeNull();
  });

  it("skips a node whose latest iteration is no longer failed", () => {
    const run = makeRun("awaiting_retry", [exec("build_it", "failed", 1), exec("build_it", "completed", 2)]);
    expect(retryTarget(run)).toBeNull();
  });
});

describe("reviewTarget", () => {
  it("is an awaiting-human run's first waiting gate", () => {
    expect(reviewTarget(makeRun("awaiting_human", WAITING))?.nodeId).toBe("review_gate");
  });

  it("with two waiting gates, takes the first in attention order", () => {
    const run = makeRun("awaiting_human", [exec("other_gate", "awaiting_human"), ...WAITING]);
    expect(reviewTarget(run)?.nodeId).toBe("review_gate");
  });

  it("is absent unless the run is awaiting human", () => {
    expect(reviewTarget(makeRun("running", WAITING))).toBeNull();
  });
});

describe("pause and cancel", () => {
  it("only a running run can pause", () => {
    expect(canPauseRun("running")).toBe(true);
    expect(canPauseRun("paused")).toBe(false);
  });

  it.each(["completed", "failed", "cancelled", "blocked"])("%s cannot be cancelled", (status) => {
    expect(canCancelRun(status)).toBe(false);
  });

  it.each(["running", "paused", "pending", "awaiting_human", "awaiting_retry"])("%s can be cancelled", (status) => {
    expect(canCancelRun(status)).toBe(true);
  });
});
