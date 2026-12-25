import { formatNodeLabel } from "@/components/runs/DagNode";
import { classifyActiveNodes, latestExecution } from "@/lib/runFocus";
import { isTerminalRunStatus } from "@/lib/runStatus";
import type { RunResponse } from "@/lib/types";

export interface RetryTarget {
  nodeId: string;
  nodeExecId: string;
  label: string;
}

export interface ReviewTarget {
  nodeId: string;
  label: string;
}

export type PrimaryRunAction =
  | { kind: "retry"; target: RetryTarget }
  | { kind: "resume" }
  | { kind: "review"; target: ReviewTarget };

/** An awaiting-retry run's first failed node, by its latest iteration. */
export function retryTarget(run: RunResponse): RetryTarget | null {
  if (run.status !== "awaiting_retry") return null;
  for (const node of classifyActiveNodes(run).attention) {
    const exec = latestExecution(run, node.template_node_id);
    if (exec?.status === "failed") {
      return { nodeId: node.template_node_id, nodeExecId: exec.id, label: formatNodeLabel(node.label) };
    }
  }
  return null;
}

/** An awaiting-human run's first waiting gate, in attention order. */
export function reviewTarget(run: RunResponse): ReviewTarget | null {
  if (run.status !== "awaiting_human") return null;
  for (const node of classifyActiveNodes(run).attention) {
    if (latestExecution(run, node.template_node_id)?.status === "awaiting_human") {
      return { nodeId: node.template_node_id, label: formatNodeLabel(node.label) };
    }
  }
  return null;
}

/** The one action the header leads with for this run's state, if any. */
export function primaryRunAction(run: RunResponse): PrimaryRunAction | null {
  if (run.status === "awaiting_retry") {
    const target = retryTarget(run);
    return target && { kind: "retry", target };
  }
  if (run.status === "paused") return { kind: "resume" };
  if (run.status === "awaiting_human") {
    const target = reviewTarget(run);
    return target && { kind: "review", target };
  }
  return null;
}

export function canPauseRun(status: string): boolean {
  return status === "running";
}

export function canCancelRun(status: string): boolean {
  return !isTerminalRunStatus(status);
}
