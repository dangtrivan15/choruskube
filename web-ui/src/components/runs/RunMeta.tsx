import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { MetaLine } from "@/components/ui/MetaLine";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import { StoryTasksDialog } from "./StoryTaskChecklist";
import PullRequestLinks from "./PullRequestLinks";
import PromptViewerDialog from "./PromptViewerDialog";
import RunDetails from "./RunDetails";
import { HeldApprovalChip } from "./RunSummary";
import { useRunStoryTasks } from "@/hooks/useStoryRuns";
import { isStoryRun, mergedCount, tasksStillMerging } from "@/lib/storyRuns";
import { withoutLeadingTitle } from "@/lib/textPreview";
import type { GateStampResponse, RunResponse } from "@/lib/types";

interface RunMetaProps {
  run: RunResponse;
  /** The page's title; a request whose first line repeats it is shown without that line. */
  title: string;
  status: React.ReactNode;
  heldApproval?: GateStampResponse | null;
}

/** What changes about the run on one muted line under the title; the rest is behind Details. */
export default function RunMeta({ run, title, status, heldApproval }: RunMetaProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(false);
  const chipRef = useRef<HTMLButtonElement>(null);
  const detailsRef = useRef<HTMLButtonElement>(null);
  const storyRun = isStoryRun(run);
  const { data: storyTasks } = useRunStoryTasks(run.id, storyRun);

  return (
    <MetaLine data-testid="run-header-meta">
      {status}
      {heldApproval && <HeldApprovalChip stamp={heldApproval} />}
      {storyRun && storyTasks && tasksStillMerging(storyTasks) && (
        <Button
          type="button"
          variant="link"
          size="xs"
          className="h-auto px-0"
          ref={chipRef}
          data-testid="run-summary-story-tasks"
          onClick={() => setTasksOpen(true)}
        >
          Tasks {mergedCount(storyTasks).merged} of {storyTasks.length} merged
        </Button>
      )}
      {(run.pullRequests?.length ?? 0) > 0 && <PullRequestLinks pullRequests={run.pullRequests} variant="inline" />}
      <>
        {/* Held here, not by the chip, so the list stays open after the last Task merges and the chip goes. */}
        {storyRun && (
          <StoryTasksDialog
            runId={run.id}
            open={tasksOpen}
            onOpenChange={setTasksOpen}
            finalFocus={() => chipRef.current ?? detailsRef.current}
          />
        )}
        <Popover open={detailsOpen} onOpenChange={setDetailsOpen}>
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="link"
                size="xs"
                className="h-auto px-0"
                ref={detailsRef}
                data-testid="run-summary-details"
                aria-label="Run details"
              />
            }
          >
            Details
          </PopoverTrigger>
          <RunDetails
            run={run}
            onOpenStoryTasks={
              storyRun
                ? () => {
                    setDetailsOpen(false);
                    setTasksOpen(true);
                  }
                : undefined
            }
            onOpenRequest={() => {
              setDetailsOpen(false);
              setPromptOpen(true);
            }}
          />
        </Popover>
        {run.promptText && (
          <PromptViewerDialog
            promptText={withoutLeadingTitle(run.promptText, title)}
            open={promptOpen}
            onOpenChange={setPromptOpen}
          />
        )}
      </>
    </MetaLine>
  );
}
