import { useState } from "react";
import FileUploadZone from "./FileUploadZone";
import { ChevronDown, ChevronRight, Maximize2 } from "lucide-react";
import { useSignalNode } from "@/hooks/useRuns";
import { useGateStamps } from "@/hooks/useGateStamps";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import MarkdownViewer from "@/components/ui/MarkdownViewer";
import { usePermission } from "@/hooks/usePermission";
import ReviewHistory from "./ReviewHistory";
import ArtifactBrowser from "./ArtifactBrowser";
import ArtifactList from "./ArtifactList";
import PredecessorOutputDialog from "./PredecessorOutputDialog";
import DecisionButtons, { LEGACY_DECISION_OPTIONS } from "./DecisionButtons";
import RoadmapCandidateReview from "./RoadmapCandidateReview";
import EscalationGatePanel from "./EscalationGatePanel";
import TriggerBanner from "./TriggerBanner";
import MergeOnApprovalNotice from "./MergeOnApprovalNotice";
import HeldApprovalNotice from "./HeldApprovalNotice";
import AwaitStoryRevisionNotice from "./AwaitStoryRevisionNotice";
import StoryTaskDeletionList from "./StoryTaskDeletionList";
import StoryTaskBlockerCallout from "./StoryTaskBlockerCallout";
import { parseGateTrigger, isEscalationGate, MAX_GATE_FEEDBACK_LENGTH } from "@/lib/decisions";
import { latestStampFor } from "@/lib/gateStamps";
import type {
  ResolvedArtifactGroup,
  RoadmapCandidatesDocument,
  EscalationContext,
  RunPullRequestResponse,
  StoryTaskDeletion,
  StoryTaskBlocker,
} from "@/lib/types";
import type { MergeMethod } from "@/lib/mergeOnApproval";
import { STATUS_TONE_CLASSES } from "@/lib/statusColors";

interface PredecessorOutput {
  nodeLabel: string;
  result: string | null;
  execId: string | null;
}

interface HumanGatePanelProps {
  runId: string;
  nodeExecId: string;
  loopGroup: string | null;
  nodeLabel: string;
  iteration: number;
  predecessorOutputs?: PredecessorOutput[];
  nodeResult?: string | null;
  requiredArtifacts?: ResolvedArtifactGroup[] | null;
  /**
   * The Roadmap Provisioner analyzer's structured Epic/Story/Task breakdown for
   * this gate, if any. `null`/`undefined` means no breakdown is available — the
   * panel renders exactly what it renders today. When present, the reviewer's
   * (possibly edited) copy is included as `editedCandidates` on the signal call.
   * A document — no longer a bare Epic array.
   */
  candidateBreakdown?: RoadmapCandidatesDocument | null;
  /** The triggering reviewer's decision string, e.g. `need_human_decision:review_conflict`. */
  triggerDecision?: string | null;
  /**
   * Valid decisions for this gate — outgoing edge conditions from the template
   * node. Drives the action buttons. Falls back to legacy approve/reject when
   * empty (e.g. snapshot missing).
   */
  decisionOptions?: readonly string[];
  /**
   * Why this run was escalated to the Supervisor, or absent/`null` for an ordinary
   * gate. Only meaningful when `decisionOptions` are all `route:*` — see
   * `isEscalationGate`. `category`/`summary` may be `null` even then (unreadable
   * `escalation.md`); the panel must stay routable regardless.
   */
  escalation?: EscalationContext | null;
  /** Set when the snapshot node declares `merge_pull_requests`; renders the merge notice. */
  mergeOnApproval?: { method: MergeMethod; pullRequests: RunPullRequestResponse[] } | null;
  /** The run's Task's Story and its Epic, for the await-story-revision notice's links. */
  storyId?: string | null;
  epicId?: string | null;
  /** Tasks approving this gate deletes; absent unless it seeds a Story run's Task set. */
  storyTaskDeletions?: StoryTaskDeletion[] | null;
  /** What approving would leave waiting outside the Story. */
  storyTaskBlockers?: StoryTaskBlocker[] | null;
}

/** Task Delivery's gate that parks a run until its Story's spec is revised. */
const AWAIT_STORY_REVISION_LABEL = "await_story_revision";

export default function HumanGatePanel({
  runId,
  nodeExecId,
  loopGroup,
  nodeLabel,
  iteration,
  predecessorOutputs = [],
  nodeResult,
  requiredArtifacts,
  candidateBreakdown,
  triggerDecision,
  decisionOptions,
  escalation,
  mergeOnApproval,
  storyId = null,
  epicId = null,
  storyTaskDeletions = null,
  storyTaskBlockers = null,
}: HumanGatePanelProps) {
  const [feedback, setFeedback] = useState("");
  const [outputExpanded, setOutputExpanded] = useState(true);
  const [expandedPredIdx, setExpandedPredIdx] = useState<number | null>(null);
  const [attachmentFiles, setAttachmentFiles] = useState<File[]>([]);
  const [editedCandidates, setEditedCandidates] = useState<RoadmapCandidatesDocument>(
    candidateBreakdown ?? { milestones: [], epics: [], dependencies: [] }
  );
  const signalMutation = useSignalNode(runId);
  const { data: stamps } = useGateStamps(runId);
  const { canOperate } = usePermission();

  const trigger = parseGateTrigger(triggerDecision);
  // TriggerBanner is shown for gates whose edge set includes the v23 rereview/redraft
  // actions — the banner explains *why* a non-approval flow exists for this gate.
  const options = decisionOptions && decisionOptions.length > 0 ? decisionOptions : LEGACY_DECISION_OPTIONS;
  const isV23Gate = options.includes("rereview") || options.includes("redraft");
  const isEscalation = isEscalationGate(options);

  function handleSubmit(decision: string) {
    // For rereview/redraft/route:*, attach the typed guidance as `human_guidance.md` so
    // the next node reads it from /workspace/in/<gate_label>/human_guidance.md. The
    // existing `feedback` channel still goes to the signal payload (audit log).
    let files = attachmentFiles;
    if (
      (decision === "rereview" || decision === "redraft" || decision.startsWith("route:")) &&
      feedback.trim()
    ) {
      const guidanceFile = new File([feedback], "human_guidance.md", { type: "text/markdown" });
      files = [guidanceFile, ...attachmentFiles];
    }
    signalMutation.mutate(
      {
        nodeExecId,
        decision,
        feedback,
        files,
        ...(candidateBreakdown != null ? { editedCandidates } : {}),
      },
      {
        onSuccess: () => {
          setFeedback("");
          setAttachmentFiles([]);
        },
      }
    );
  }

  return (
    <div className="space-y-4">
      {/* Node header */}
      <div>
        <h3 className="text-sm font-semibold">{nodeLabel}</h3>
        <div className="mt-1 flex items-center gap-2">
          <Badge variant="outline">Iteration {iteration}</Badge>
          <Badge className={STATUS_TONE_CLASSES.warning.badge}>
            Awaiting Review
          </Badge>
        </div>
      </div>

      {isEscalation ? (
        <EscalationGatePanel
          runId={runId}
          escalation={escalation}
          requiredArtifacts={requiredArtifacts}
          decisionOptions={options}
          guidance={feedback}
          onGuidanceChange={setFeedback}
          onConfirm={handleSubmit}
          isPending={signalMutation.isPending}
          readOnly={!canOperate}
        />
      ) : (
        <>
          {isV23Gate && trigger.kind !== "approved" && (
            <TriggerBanner trigger={trigger} />
          )}

          {nodeLabel === AWAIT_STORY_REVISION_LABEL && (
            <AwaitStoryRevisionNotice runId={runId} storyId={storyId} epicId={epicId} />
          )}

          <StoryTaskDeletionList deletions={storyTaskDeletions} />
          <StoryTaskBlockerCallout blockers={storyTaskBlockers} />

          <Separator />

          {/* Required artifacts (new mode) or previous step output (legacy mode) */}
          {requiredArtifacts != null ? (
            requiredArtifacts.length > 0 && (
              <>
                <ArtifactList runId={runId} groups={requiredArtifacts} />
                <Separator />
              </>
            )
          ) : (
            predecessorOutputs.length > 0 && (
              <>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => setOutputExpanded(!outputExpanded)}
                      className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground"
                    >
                      {outputExpanded ? (
                        <ChevronDown className="h-4 w-4" />
                      ) : (
                        <ChevronRight className="h-4 w-4" />
                      )}
                      Previous Step Output
                    </button>
                    {outputExpanded && predecessorOutputs.length === 1 && predecessorOutputs[0].result && (
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => setExpandedPredIdx(0)}
                        aria-label="Expand predecessor output"
                      >
                        <Maximize2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                  {outputExpanded &&
                    predecessorOutputs.map((pred, i) => (
                      <div key={i} className="space-y-2">
                        {predecessorOutputs.length > 1 && (
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-medium text-muted-foreground">
                              {pred.nodeLabel}
                            </span>
                            {pred.result && (
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                onClick={() => setExpandedPredIdx(i)}
                                aria-label="Expand predecessor output"
                              >
                                <Maximize2 className="h-3.5 w-3.5" />
                              </Button>
                            )}
                          </div>
                        )}
                        {pred.result ? (
                          <>
                            <MarkdownViewer content={pred.result} maxHeight="max-h-72" />
                            <PredecessorOutputDialog
                              nodeLabel={pred.nodeLabel}
                              resultContent={pred.result}
                              open={expandedPredIdx === i}
                              onOpenChange={(open) => {
                                if (!open) setExpandedPredIdx(null);
                              }}
                            />
                          </>
                        ) : (
                          <p className="text-sm italic text-muted-foreground">
                            No output available
                          </p>
                        )}
                        {pred.execId && (
                          <ArtifactBrowser runId={runId} execId={pred.execId} />
                        )}
                      </div>
                    ))}
                </div>
                <Separator />
              </>
            )
          )}

          {/* Roadmap candidate breakdown (editable), when the analyzer produced one */}
          {candidateBreakdown != null && (
            <>
              <RoadmapCandidateReview value={editedCandidates} onChange={setEditedCandidates} />
              <Separator />
            </>
          )}

          {/* Review history */}
          <ReviewHistory runId={runId} loopGroup={loopGroup} />

          <Separator />

          {/* Node result */}
          {nodeResult && (
            <>
              <div className="space-y-1.5">
                <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Chat Transcript
                </h4>
                <MarkdownViewer content={nodeResult} maxHeight="max-h-48" />
              </div>
              <Separator />
            </>
          )}

          {canOperate && (
            <>
              {/* Feedback form */}
              <div className="space-y-2">
                <label
                  htmlFor="feedback"
                  className="text-xs font-medium uppercase tracking-wide text-muted-foreground"
                >
                  Feedback
                </label>
                <Textarea
                  id="feedback"
                  data-testid="gate-feedback-input"
                  placeholder="Provide feedback for the AI agent..."
                  value={feedback}
                  onChange={(e) => setFeedback(e.target.value)}
                  disabled={signalMutation.isPending}
                  maxLength={MAX_GATE_FEEDBACK_LENGTH}
                />
              </div>

              <FileUploadZone onFilesChange={setAttachmentFiles} disabled={signalMutation.isPending} />

              <HeldApprovalNotice stamp={latestStampFor(stamps, nodeLabel)} nodeExecId={nodeExecId} />

              {mergeOnApproval && (
                <MergeOnApprovalNotice
                  method={mergeOnApproval.method}
                  pullRequests={mergeOnApproval.pullRequests}
                />
              )}

              <DecisionButtons
                options={options}
                onSubmit={handleSubmit}
                isPending={signalMutation.isPending}
                feedback={feedback}
                trigger={trigger}
                testIdPrefix="gate"
              />
            </>
          )}
        </>
      )}

    </div>
  );
}
