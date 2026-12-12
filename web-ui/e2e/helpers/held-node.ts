/**
 * held-node.ts — the node a run-scoped spec checks with a real agent secret: one of the two kinds of
 * node a pod runs, held running until the spec cancels its run (`e2e-session-hold`, whose probes
 * hold with `--hold release`).
 */
import { expect } from "@playwright/test";
import { uniqueName, type RepoGroupSummary, type TestApiClient, type WorkflowRun } from "./api-client";
import { launchedNodeOf, sessionLoopLines } from "./docker";

export interface HeldNode {
  /** How a test title names it. */
  kind: string;
  /** Its label in `e2e-session-hold`. */
  label: "first" | "second";
  /** Whether a warm pod pulled it: its secret was minted by that pod, else by its Worker at launch. */
  pulled: boolean;
  inputs: { first_hold: string; second_hold: string };
}

export const HELD_NODES: readonly HeldNode[] = [
  { kind: "a first node", label: "first", pulled: false, inputs: { first_hold: "release", second_hold: "0" } },
  {
    kind: "a warm pod's later node",
    label: "second",
    pulled: true,
    inputs: { first_hold: "0", second_hold: "release" },
  },
];

/** Starts an `e2e-session-hold` run whose `held` node holds until the run is cancelled. */
export async function startHeldRun(
  api: TestApiClient,
  project: RepoGroupSummary,
  held: HeldNode,
  namePrefix: string,
): Promise<WorkflowRun> {
  const template = await api.getTemplateByName("e2e-session-hold");
  return api.startRun({
    graphTemplateId: template.id,
    name: uniqueName(namePrefix),
    inputs: { software_project_id: project.id, ...held.inputs },
  });
}

/**
 * Fails unless `container` runs execId as `held` says. A pod's mounted config names the node it was
 * launched for, and its loop logs `running node <id>` only for a node it pulled after that one.
 */
export async function expectHeldNodePlacement(container: string, execId: string, held: HeldNode): Promise<void> {
  const launchedFor = await launchedNodeOf(container);
  const pulled = (await sessionLoopLines(container)).includes(`session-loop: running node ${execId}`);
  if (held.pulled) {
    expect(pulled && launchedFor !== execId, `${held.kind} was pulled by a pod launched for another node`).toBe(true);
  } else {
    expect(!pulled && launchedFor === execId, `${held.kind} runs on the pod launched for it`).toBe(true);
  }
}
