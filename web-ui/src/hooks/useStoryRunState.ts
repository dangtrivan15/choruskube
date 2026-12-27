import { useBlockingChain } from "@/hooks/useBlockingChain";
import { storyRunLive } from "@/lib/storyRuns";
import type { BlockingChainNode, StoryResponse, StoryRunRef } from "@/lib/types";

export interface StoryRunState {
  latest: StoryRunRef | null;
  live: boolean;
  lastBlocked: boolean;
  blocked: boolean;
  blockers: BlockingChainNode[];
}

/**
 * The Start button and the page's attention read one rule. The chain is asked only while no
 * run is live, as the server refuses a start then.
 */
export function useStoryRunState(story: StoryResponse): StoryRunState {
  const latest = story.latestRun ?? null;
  const live = storyRunLive(story);
  const chain = useBlockingChain("story", story.id, !live).data;
  const blocked = !live && chain?.readiness === "BLOCKED";
  return {
    latest,
    live,
    lastBlocked: !live && latest?.status === "blocked",
    blocked,
    blockers: blocked ? (chain?.blockedBy ?? []) : [],
  };
}
