import { useState } from "react";
import { Button } from "@/components/ui/button";
import { MetaLine } from "@/components/ui/MetaLine";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { StoryTaskProgressChip } from "./StoryTaskChecklist";
import PullRequestLinks from "./PullRequestLinks";
import PromptViewerDialog from "./PromptViewerDialog";
import AutopilotRunBadge from "./AutopilotRunBadge";
import { HeldApprovalChip, SpecVersionNote } from "./RunSummary";
import { isStoryRun, shortRunId } from "@/lib/storyRuns";
import { withoutLeadingTitle } from "@/lib/textPreview";
import type { GateStampResponse, RunResponse } from "@/lib/types";

interface RunMetaProps {
  run: RunResponse;
  /** The page's title; a template name or request line that repeats it is left out. */
  title: string;
  status: React.ReactNode;
  heldApproval?: GateStampResponse | null;
}

/** The run's facts on one muted line under the title. */
export default function RunMeta({ run, title, status, heldApproval }: RunMetaProps) {
  const [promptOpen, setPromptOpen] = useState(false);
  const since = run.startedAt ?? run.createdAt;

  return (
    <MetaLine data-testid="run-header-meta">
      {status}
      {heldApproval && <HeldApprovalChip stamp={heldApproval} />}
      {title !== run.templateName && run.templateName}
      <span className="font-mono">{shortRunId(run.id)}</span>
      {isStoryRun(run) && <StoryTaskProgressChip runId={run.id} />}
      {(run.pullRequests?.length ?? 0) > 0 && <PullRequestLinks pullRequests={run.pullRequests} variant="inline" />}
      {run.storySpecVersion != null && <SpecVersionNote version={run.storySpecVersion} />}
      {run.autopilotId != null && <AutopilotRunBadge autopilotId={run.autopilotId} />}
      <RelativeTime date={since} prefix={run.startedAt ? "started" : "created"} />
      {run.promptText && (
        <>
          <Button
            type="button"
            variant="link"
            size="xs"
            className="h-auto px-0"
            data-testid="run-summary-prompt"
            aria-haspopup="dialog"
            onClick={() => setPromptOpen(true)}
          >
            Request
          </Button>
          <PromptViewerDialog
            promptText={withoutLeadingTitle(run.promptText, title)}
            open={promptOpen}
            onOpenChange={setPromptOpen}
          />
        </>
      )}
    </MetaLine>
  );
}
