import { trimRunName } from "./inferRunName";
import { shortRunId } from "./storyRuns";
import type { PendingGateResponse, RunResponse } from "./types";

/** The server names a story run with this prefix and the Story's title. */
export const STORY_RUN_NAME_PREFIX = "Story run: ";

export function isGeneratedStoryRunName(name: string, storyTitle: string): boolean {
  const generated = STORY_RUN_NAME_PREFIX + storyTitle;
  return name === generated || name === trimRunName(generated);
}

/** What the page calls the run: the Story's title for a story run that still has its generated name. */
export function runTitle(run: Pick<RunResponse, "name" | "templateName" | "story">): string {
  if (run.story && run.name && isGeneratedStoryRunName(run.name, run.story.title)) return run.story.title;
  return run.name ?? run.templateName;
}

/** A gate's run title; the server sends "" for a run with no name, so an empty name falls to the short id. */
export function gateRunTitle(gate: Pick<PendingGateResponse, "runId" | "runName" | "story">): string {
  if (gate.story && gate.runName && isGeneratedStoryRunName(gate.runName, gate.story.title)) return gate.story.title;
  return gate.runName || `Run ${shortRunId(gate.runId)}`;
}
