import { useId, useState } from "react";
import { Link } from "react-router";
import { Play } from "lucide-react";
import Authorized from "@/components/Authorized";
import { Button } from "@/components/ui/button";
import StatusCallout from "@/components/ui/StatusCallout";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useBlockingChain } from "@/hooks/useBlockingChain";
import { useStartStoryRun } from "@/hooks/useStoryRuns";
import { apiErrorMessage } from "@/lib/api";
import { isTerminalRunStatus } from "@/lib/runStatus";
import type { StoryResponse } from "@/lib/types";

/** Where work on a Story starts: one story run plans it, then builds, reviews and tests every Task. */
export default function StoryRunControls({ story }: { story: StoryResponse }) {
  const startRun = useStartStoryRun();
  const reasonId = useId();
  const [open, setOpen] = useState(false);

  const latest = story.latestRun ?? null;
  // `openDesignRunId` counts every open run of the Story, a story run included, and it is what
  // the server's start guard refuses on.
  const storyRunOpen = story.openDesignRunId != null && story.openDesignRunId === latest?.id;
  const live = latest != null && (storyRunOpen || !isTerminalRunStatus(latest.status));
  const otherRunOpen = !live && story.openDesignRunId != null;
  const canStart = !live && !otherRunOpen;

  const chainQuery = useBlockingChain("story", story.id, canStart);
  const isBlocked = chainQuery.data?.readiness === "BLOCKED";

  function close() {
    setOpen(false);
    startRun.reset();
  }

  if (live) {
    return (
      <StatusCallout tone="info" data-testid="story-run-live" title="Story run in progress">
        <Link to={`/runs/${latest.id}`} className="underline">
          Open the run
        </Link>
      </StatusCallout>
    );
  }

  if (otherRunOpen) {
    return (
      <StatusCallout tone="info" data-testid="story-design-run-open" title="A Story Design run is open on this Story">
        <Link to={`/runs/${story.openDesignRunId}`} className="underline">
          Open the run
        </Link>
      </StatusCallout>
    );
  }

  // A disabled native <button> receives no pointer events, so the Tooltip's trigger is a wrapping span.
  const button = (
    <Button
      data-testid="story-start-run-button"
      size="sm"
      onClick={() => setOpen(true)}
      disabled={isBlocked}
      aria-describedby={isBlocked ? reasonId : undefined}
    >
      <Play className="size-4" />
      Start run
    </Button>
  );
  const blockers = chainQuery.data?.blockedBy ?? [];

  return (
    <div className="space-y-3">
      {latest?.status === "blocked" && (
        <StatusCallout tone="neutral" data-testid="story-run-last-blocked">
          <p>
            The last run ended blocked: a Task in its plan waits on work outside this Story. The Autopilot
            starts the Story again once that work merges.
          </p>
          <Link to={`/runs/${latest.id}`} className="underline">
            Open the run
          </Link>
        </StatusCallout>
      )}

      <Authorized require="canOperate">
        {isBlocked ? (
          <Tooltip>
            <TooltipTrigger
              data-testid="story-start-run-button-tooltip-trigger"
              render={<span className="inline-flex" />}
            >
              {button}
            </TooltipTrigger>
            <TooltipContent data-testid="story-start-run-blocked-tooltip">
              <p className="font-medium">Blocked by</p>
              <ul className="list-disc pl-4">
                {blockers.map((b) => (
                  <li key={`${b.itemType}-${b.itemId}`}>{b.title}</li>
                ))}
              </ul>
            </TooltipContent>
          </Tooltip>
        ) : (
          button
        )}
        {isBlocked && (
          <p id={reasonId} data-testid="story-start-run-reason" className="text-sm text-muted-foreground">
            Blocked by: {blockers.map((b) => b.title).join(", ")}
          </p>
        )}
      </Authorized>

      <Dialog
        open={open}
        onOpenChange={(isOpen) => {
          if (isOpen) setOpen(true);
          else close();
        }}
      >
        <DialogContent data-testid="story-start-run-dialog">
          <DialogHeader>
            <DialogTitle>Start a story run</DialogTitle>
            <DialogDescription>
              Plans &ldquo;{story.title}&rdquo;, waits for you to approve the plan, then builds, reviews and
              tests every Task in it.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            {startRun.isError && (
              <p data-testid="story-start-run-error" className="text-sm text-destructive mr-auto">
                {apiErrorMessage(startRun.error, "Failed to start the story run.")}
              </p>
            )}
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button
              data-testid="story-start-run-confirm"
              onClick={() => startRun.mutate(story.id, { onSuccess: () => setOpen(false) })}
              disabled={startRun.isPending}
            >
              {startRun.isPending ? "Starting..." : "Start run"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
