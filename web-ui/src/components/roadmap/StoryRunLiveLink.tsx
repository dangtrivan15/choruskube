import { Link } from "react-router";
import { useRunStoryTasks } from "@/hooks/useStoryRuns";
import { mergedCount } from "@/lib/storyRuns";
import type { StoryResponse } from "@/lib/types";

/** The Story's live run as one meta link, with how many of its Tasks have merged so far. */
export default function StoryRunLiveLink({ story }: { story: StoryResponse }) {
  const runId = story.latestRun?.id ?? "";
  const { data } = useRunStoryTasks(runId, runId !== "");
  const progress = data && data.length > 0 ? mergedCount(data) : null;

  return (
    <Link to={`/runs/${runId}`} data-testid="story-run-live-link" className="font-medium text-primary underline">
      Run in progress{progress && ` · ${progress.merged} of ${progress.total} merged`}{" "}
      <span aria-hidden="true">↗</span>
    </Link>
  );
}
