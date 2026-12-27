import { useState } from "react";
import { Button } from "@/components/ui/button";
import { MetaLine } from "@/components/ui/MetaLine";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import { StoryTaskProgressChip } from "./StoryTaskChecklist";
import PullRequestLinks from "./PullRequestLinks";
import PromptViewerDialog from "./PromptViewerDialog";
import RunDetails from "./RunDetails";
import { HeldApprovalChip } from "./RunSummary";
import { useRunStoryTasks } from "@/hooks/useStoryRuns";
import { isStoryRun, tasksStillMerging } from "@/lib/storyRuns";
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
  const storyRun = isStoryRun(run);
  const { data: storyTasks } = useRunStoryTasks(run.id, storyRun);

  return (
    <MetaLine data-testid="run-header-meta">
      {status}
      {heldApproval && <HeldApprovalChip stamp={heldApproval} />}
      {storyRun && storyTasks && tasksStillMerging(storyTasks) && <StoryTaskProgressChip runId={run.id} />}
      {(run.pullRequests?.length ?? 0) > 0 && <PullRequestLinks pullRequests={run.pullRequests} variant="inline" />}
      <>
        <Popover open={detailsOpen} onOpenChange={setDetailsOpen}>
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="link"
                size="xs"
                className="h-auto px-0"
                data-testid="run-summary-details"
              />
            }
          >
            Details
          </PopoverTrigger>
          <RunDetails
            run={run}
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
