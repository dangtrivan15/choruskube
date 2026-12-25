import { useState } from "react";
import { Info, Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import MarkdownViewer from "@/components/ui/MarkdownViewer";
import TruncatedText from "@/components/ui/TruncatedText";
import RoadmapBreadcrumb from "@/components/roadmap/RoadmapBreadcrumb";
import TaskStatusBadge from "@/components/roadmap/TaskStatusBadge";
import StoryTaskChecklist from "./StoryTaskChecklist";
import PullRequestLinks from "./PullRequestLinks";
import PromptViewerDialog from "./PromptViewerDialog";
import { formatNodeLabel } from "@/lib/nodeLabel";
import { firstLinePreview } from "@/lib/textPreview";
import { cn } from "@/lib/utils";
import { roadmapLevelMeta } from "@/lib/roadmapLevel";
import { isStoryRun } from "@/lib/storyRuns";
import type { GateStampResponse, RunResponse } from "@/lib/types";
import { SectionHeading } from "@/components/ui/SectionHeading";

/** The node a "Review …"/"Failed: …" shortcut points at — not a bare `SnapshotNode`, since the
 * bar needs to know which of the two attention kinds it is to choose the right wording. */
export interface AttentionNodeRef {
  templateNodeId: string;
  label: string;
  kind: "awaiting_human" | "failed";
}

function hasRunMetadata(run: RunResponse): boolean {
  return (
    !!run.promptText ||
    !!run.softwareProject ||
    !!run.task ||
    !!run.story ||
    isStoryRun(run) ||
    run.storySpecVersion != null ||
    (run.pullRequests?.length ?? 0) > 0
  );
}

export function SpecVersionNote({ version, className }: { version: number; className?: string }) {
  return (
    <span data-testid="run-summary-spec-version" className={cn("text-xs text-muted-foreground", className)}>
      Planned against spec v{version}
    </span>
  );
}

function attentionButtonLabel(attentionNode: AttentionNodeRef): string {
  const label = formatNodeLabel(attentionNode.label);
  return attentionNode.kind === "awaiting_human" ? `Review ${label}` : `Failed: ${label}`;
}

export function HeldApprovalChip({ stamp, className }: { stamp: GateStampResponse; className?: string }) {
  const text = `Approval held — re-checking against main (round ${stamp.recheckRounds} of ${stamp.maxRecheckRounds})`;
  return (
    <span data-testid="run-summary-held-approval" title={text} className={cn("text-xs text-muted-foreground", className)}>
      {text}
    </span>
  );
}

interface RunSummaryMobileBarProps {
  run: RunResponse;
  /** The page's title; the bar's context skips a fact equal to it. */
  title?: string;
  attentionNode?: AttentionNodeRef | null;
  heldApproval?: GateStampResponse | null;
  onOpenInfo: () => void;
  onSelectNode: (nodeId: string) => void;
}

/** Phone one-line bar: a "Run info" sheet opener, a short context label, and (when a gate is
 * waiting or a node failed) the "Review …"/"Failed: …" shortcut. */
export function RunSummaryMobileBar({
  run,
  title,
  attentionNode,
  heldApproval,
  onOpenInfo,
  onSelectNode,
}: RunSummaryMobileBarProps) {
  const task = run.task ? { meta: roadmapLevelMeta("task"), text: run.task.title } : null;
  const story = run.story && !run.task ? { meta: roadmapLevelMeta("story"), text: run.story.title } : null;
  const levelFact = [task, story].find((f) => f && f.text !== title);
  const plainFact = [run.softwareProject?.name, run.promptText ? firstLinePreview(run.promptText) : null].find(
    (text) => text && text !== title,
  );

  return (
    <div data-testid="run-summary-mobile-bar" className="flex items-center gap-2 px-3 py-1.5">
      <Button variant="ghost" size="sm" data-testid="run-info-open-button" onClick={onOpenInfo}>
        <Info className="size-3.5" data-icon="inline-start" />
        Run info
      </Button>
      <div className="flex min-w-0 flex-1 items-center gap-1 text-xs text-muted-foreground">
        {levelFact ? (
          <>
            <levelFact.meta.Icon className={`size-3.5 shrink-0 ${levelFact.meta.textClass}`} aria-hidden="true" />
            <TruncatedText className="min-w-0">{levelFact.text}</TruncatedText>
          </>
        ) : plainFact ? (
          <TruncatedText className="min-w-0">{plainFact}</TruncatedText>
        ) : null}
      </div>
      {heldApproval && <HeldApprovalChip stamp={heldApproval} className="min-w-0 shrink truncate" />}
      {attentionNode && (
        <Button
          data-testid="run-attention-button"
          variant="outline"
          size="sm"
          className="min-w-0 max-w-[50%] shrink"
          aria-label={attentionButtonLabel(attentionNode)}
          onClick={() => onSelectNode(attentionNode.templateNodeId)}
        >
          <span className="min-w-0 truncate">{attentionButtonLabel(attentionNode)}</span>
        </Button>
      )}
    </div>
  );
}

interface RunSummaryDetailsProps {
  run: RunResponse;
}

/** Stacked "Run info" sheet body (phone) — full, untruncated titles and the request in full. */
export function RunSummaryDetails({ run }: RunSummaryDetailsProps) {
  const [promptDialogOpen, setPromptDialogOpen] = useState(false);

  const hasMetadata = hasRunMetadata(run);

  return (
    <div data-testid="run-summary" data-variant="details" className="space-y-4 p-4">
      {!hasMetadata && <p className="text-sm text-muted-foreground">No run metadata available.</p>}
      {run.promptText && (
        <div className="space-y-1.5" data-testid="run-summary-prompt">
          <div className="flex items-center justify-between">
            <SectionHeading as="h3">
              Feature Request
            </SectionHeading>
            <Button
              variant="ghost"
              size="icon-xs"
              data-testid="run-summary-prompt-expand"
              aria-label="Expand feature request"
              onClick={() => setPromptDialogOpen(true)}
            >
              <Maximize2 className="size-3.5" />
            </Button>
          </div>
          <MarkdownViewer content={run.promptText} maxHeight="max-h-64" headingLevel={4} />
          <PromptViewerDialog
            promptText={run.promptText}
            open={promptDialogOpen}
            onOpenChange={setPromptDialogOpen}
          />
        </div>
      )}
      {run.softwareProject && (
        <div className="flex items-start gap-1.5" data-testid="run-summary-software-project">
          <span className="text-muted-foreground">Software Project:</span>
          <span className="break-words font-medium">{run.softwareProject.name}</span>
        </div>
      )}
      {run.task && (
        <div className="space-y-2">
          <RoadmapBreadcrumb task={run.task} variant="stacked" />
          <div className="flex items-center gap-1.5">
            <span className="text-muted-foreground">Status:</span>
            <span data-testid="run-summary-task-status"><TaskStatusBadge status={run.task.status} /></span>
          </div>
        </div>
      )}
      {run.story && !run.task && <RoadmapBreadcrumb story={run.story} variant="stacked" />}
      {isStoryRun(run) && (
        <div className="space-y-1.5" data-testid="run-summary-story-tasks-section">
          <SectionHeading as="h3">Story Tasks</SectionHeading>
          <StoryTaskChecklist runId={run.id} />
        </div>
      )}
      {run.storySpecVersion != null && <SpecVersionNote version={run.storySpecVersion} className="block text-sm" />}
      {(run.pullRequests?.length ?? 0) > 0 && <PullRequestLinks pullRequests={run.pullRequests} />}
    </div>
  );
}
