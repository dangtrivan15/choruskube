import { useState } from "react";
import { Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogError,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useStoryRunState } from "@/hooks/useStoryRunState";
import { useStartStoryRun } from "@/hooks/useStoryRuns";
import { useUpdateStoryStage } from "@/hooks/useStories";
import { readyToRollOut, tasksAllDone } from "@/lib/boardLanes";
import { apiErrorMessage } from "@/lib/api";
import { usePermission } from "@/hooks/usePermission";
import type { StoryResponse } from "@/lib/types";

/** Where work on a Story starts: one story run plans it, then builds, reviews and tests every Task. */
export default function StoryRunControls({
  story,
  reasonId,
  secondary,
}: {
  story: StoryResponse;
  /** The id of the page's text that says what blocks the Story. */
  reasonId?: string;
  /** Beside Roll out, Start is the outline action. */
  secondary?: boolean;
}) {
  const startRun = useStartStoryRun();
  const rollOut = useUpdateStoryStage();
  const { canOperate } = usePermission();
  const { live, blocked } = useStoryRunState(story);
  const [open, setOpen] = useState(false);

  function close() {
    setOpen(false);
    startRun.reset();
    rollOut.reset();
  }

  if (live || !canOperate) return null;

  // A finished Story can still take a new run (more work for it), so Start asks rather than refuses.
  const finished = tasksAllDone(story.progress);
  const canRollOut = readyToRollOut(story.stage, story.progress);
  const busy = startRun.isPending || rollOut.isPending;

  return (
    <>
      <Button
        data-testid="story-start-run-button"
        size="sm"
        variant={secondary ? "outline" : "default"}
        onClick={() => setOpen(true)}
        disabled={blocked}
        aria-describedby={blocked ? reasonId : undefined}
      >
        <Play aria-hidden data-icon="inline-start" />
        Start run
      </Button>

      <Dialog
        open={open}
        onOpenChange={(isOpen) => {
          if (isOpen) setOpen(true);
          else close();
        }}
      >
        <DialogContent data-testid="story-start-run-dialog">
          {finished ? (
            <DialogHeader>
              <DialogTitle>
                {story.progress.totalTasks === 1
                  ? "The one Task of this Story is done"
                  : `All ${story.progress.totalTasks} Tasks of this Story are done`}
              </DialogTitle>
              <DialogDescription data-testid="story-start-run-finished">
                {canRollOut
                  ? "If it has shipped, roll it out. A new run plans more work for it."
                  : "It is rolled out. A new run plans more work for it."}
              </DialogDescription>
            </DialogHeader>
          ) : (
            <DialogHeader>
              <DialogTitle>Start a story run</DialogTitle>
              <DialogDescription>
                Plans &ldquo;{story.title}&rdquo;, waits for you to approve the
                plan, then builds, reviews and tests every Task in it.
              </DialogDescription>
            </DialogHeader>
          )}
          <DialogFooter>
            {(startRun.isError || rollOut.isError) && (
              <DialogError
                data-testid="story-start-run-error"
              >
                {startRun.isError
                  ? apiErrorMessage(startRun.error, "Failed to start the story run.")
                  : apiErrorMessage(rollOut.error, "Failed to roll out the story.")}
              </DialogError>
            )}
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button
              data-testid="story-start-run-confirm"
              variant={canRollOut ? "outline" : "default"}
              onClick={() =>
                startRun.mutate(story.id, { onSuccess: () => setOpen(false) })
              }
              disabled={busy}
            >
              {startRun.isPending
                ? "Starting..."
                : finished
                  ? "Start a new run anyway"
                  : "Start run"}
            </Button>
            {canRollOut && (
              <Button
                data-testid="story-start-run-roll-out"
                onClick={() =>
                  rollOut.mutate(
                    { id: story.id, stage: "rolled_out" },
                    { onSuccess: () => setOpen(false) },
                  )
                }
                disabled={busy}
              >
                {rollOut.isPending ? "Rolling out..." : "Roll out"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
