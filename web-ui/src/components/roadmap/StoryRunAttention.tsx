import { Link } from "react-router";
import StatusCallout from "@/components/ui/StatusCallout";
import { useStoryRunState } from "@/hooks/useStoryRunState";
import { cn } from "@/lib/utils";
import type { StoryResponse } from "@/lib/types";

/** Everyone sees why a Story cannot start, so it is not gated by permission. */
export default function StoryRunAttention({
  story,
  reasonId,
  className,
  style,
}: {
  story: StoryResponse;
  reasonId: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const { latest, live, blocked, blockers, lastBlocked } = useStoryRunState(story);
  if (live && latest) {
    return (
      <div data-testid="story-run-attention" className={cn("space-y-2", className)} style={style}>
        <StatusCallout tone="info" data-testid="story-run-live" title="Story run in progress">
          <Link to={`/runs/${latest.id}`} className="underline">
            Open the run
          </Link>
        </StatusCallout>
      </div>
    );
  }
  if (!blocked && !lastBlocked) return null;

  return (
    <div data-testid="story-run-attention" className={cn("space-y-2", className)} style={style}>
      {blocked && (
        <StatusCallout tone="warning" data-testid="story-blocked">
          <p id={reasonId} data-testid="story-start-run-reason" className="wrap-anywhere">
            Blocked by: {blockers.map((b) => b.title).join(", ")}
          </p>
        </StatusCallout>
      )}
      {lastBlocked && latest && (
        <StatusCallout tone="neutral" data-testid="story-run-last-blocked">
          <p>
            The last run ended blocked: a Task in its plan waits on work outside
            this Story. The Autopilot starts the Story again once that work
            merges.
          </p>
          <Link to={`/runs/${latest.id}`} className="underline">
            Open the run
          </Link>
        </StatusCallout>
      )}
    </div>
  );
}
