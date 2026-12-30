import { useState } from "react";
import { Link } from "react-router";
import { CheckCircle, Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import DecisionButtons, { LEGACY_DECISION_OPTIONS } from "@/components/runs/DecisionButtons";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import MarkdownViewer from "@/components/ui/MarkdownViewer";
import { MetaLine } from "@/components/ui/MetaLine";
import { PagedList } from "@/components/ui/PagedList";
import { RelativeTime } from "@/components/ui/RelativeTime";
import TruncatedText from "@/components/ui/TruncatedText";
import SortDropdown from "@/components/ui/SortDropdown";
import { listStatus } from "@/components/ui/ListState";
import { usePageEnter } from "@/hooks/usePageEnter";
import { usePendingGates, useSignalFromDashboard } from "@/hooks/usePendingGates";
import { usePermission } from "@/hooks/usePermission";
import PredecessorOutputDialog from "@/components/runs/PredecessorOutputDialog";
import ArtifactBrowser from "@/components/runs/ArtifactBrowser";
import ArtifactList from "@/components/runs/ArtifactList";
import FileUploadZone from "@/components/runs/FileUploadZone";
import RoadmapCandidateReview from "@/components/runs/RoadmapCandidateReview";
import EscalationGatePanel from "@/components/runs/EscalationGatePanel";
import StoryTaskDeletionList from "@/components/runs/StoryTaskDeletionList";
import OutsideWaitsConfirmDialog from "@/components/runs/OutsideWaitsConfirmDialog";
import { useOutsideWaitConfirmation } from "@/hooks/useOutsideWaitConfirmation";
import { usePlanMapsWritten } from "@/hooks/usePlanMaps";
import StoryTaskBlockerCallout from "@/components/runs/StoryTaskBlockerCallout";
import { useRefetchOnRoadmapEvents } from "@/hooks/useStoryRuns";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import { isEscalationGate, MAX_GATE_FEEDBACK_LENGTH } from "@/lib/decisions";
import { enterStyle } from "@/lib/motion";
import { formatNodeLabel } from "@/lib/nodeLabel";
import { gateRunTitle } from "@/lib/runTitle";
import type { PendingGateResponse, SortParam, PaginationParams, RoadmapCandidatesDocument } from "@/lib/types";
import { SectionHeading } from "@/components/ui/SectionHeading";
import { newClickKey } from "@/lib/clickKey";

const SORT_OPTIONS = [
  { label: "Waiting (oldest first)", field: "waitingSince", direction: "asc" as const },
  { label: "Waiting (newest first)", field: "waitingSince", direction: "desc" as const },
];

export default function ApprovalsPage() {
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<SortParam | null>(null);

  const pagination: PaginationParams = { page, size: 20, sort };
  const { data: pageData, isLoading, isError, refetch } = usePendingGates(pagination);
  const gates = pageData?.content;
  useRefetchOnRoadmapEvents(["pending-gates"], gates?.some((g) => g.storyTaskDeletions != null) ?? false);
  const status = listStatus({ isLoading, isError, data: pageData }, gates?.length === 0);
  const pageEnter = usePageEnter(status !== "loading");

  return (
    <PageShell fill {...pageEnter}>
      <PageHeader
        title="Approvals"
        data-testid="approvals-heading"
        enterIndex={0}
        toolbar={
          <div className="ml-auto">
            <SortDropdown
              options={SORT_OPTIONS}
              currentSort={sort}
              onSort={(s) => {
                setSort(s);
                setPage(0);
              }}
            />
          </div>
        }
      />

      <PagedList
        data-testid="approvals-list"
        className="space-y-4"
        status={status}
        loading={[1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-48 w-full rounded-lg" />
        ))}
        error="Failed to load pending approvals. Please try again."
        onRetry={() => refetch()}
        empty={{
          icon: <CheckCircle className="size-10" />,
          title: "No pending approvals",
          description: "All human gates have been resolved.",
        }}
        page={pageData}
        onPageChange={setPage}
      >
        {/* Keyed by gate, never by position, and GateCard stays a module-level component: either slip
            loses or misplaces a card's typed feedback, open outputs and edited breakdown on a refetch. */}
        {gates?.map((g, i) => (
          <GateCard key={g.nodeExecutionId} gate={g} enterIndex={1 + i} />
        ))}
      </PagedList>
    </PageShell>
  );
}

/** This page lists many gates, and the ArchCanvas box allows one per page, so the maps open on the run. */
function ArchitectureHint({ runId, groups }: { runId: string; groups: PendingGateResponse["requiredArtifacts"] }) {
  const { written } = usePlanMapsWritten(runId, groups);
  if (!written) return null;
  return (
    <p data-testid="gate-card-architecture-hint" className="text-sm text-muted-foreground">
      This plan includes architecture maps.{" "}
      <Link to={`/runs/${runId}`} className="text-primary underline underline-offset-2">
        Open the run to walk through them.
      </Link>
    </p>
  );
}

function GateCard({ gate, enterIndex }: { gate: PendingGateResponse; enterIndex: number }) {
  const [feedback, setFeedback] = useState("");
  const [outputExpanded, setOutputExpanded] = useState(false);
  const [expandedPredIdx, setExpandedPredIdx] = useState<number | null>(null);
  const [attachmentFiles, setAttachmentFiles] = useState<File[]>([]);
  const [editedCandidates, setEditedCandidates] = useState<RoadmapCandidatesDocument>(
    gate.candidateBreakdown ?? { milestones: [], epics: [], dependencies: [] }
  );
  const signalMutation = useSignalFromDashboard();
  const { canOperate } = usePermission();
  const options = gate.decisionOptions ?? LEGACY_DECISION_OPTIONS;
  const isEscalation = isEscalationGate(options);

  const confirmation = useOutsideWaitConfirmation(gate.storyTaskDeletions, handleSubmit);

  function handleSubmit(decision: string, confirmedWaits?: string[]) {
    // rereview/redraft/route:* expect the typed guidance as `human_guidance.md` so the
    // next node reads it from /workspace/in/<gate_label>/human_guidance.md.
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
        runId: gate.runId,
        nodeExecId: gate.nodeExecutionId,
        decision,
        feedback,
        files,
        ...(gate.candidateBreakdown != null ? { editedCandidates } : {}),
        ...(confirmedWaits !== undefined ? { confirmedWaits } : {}),
        clickKey: newClickKey(),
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
    <Card
      data-testid="gate-card"
      data-node-label={gate.nodeLabel}
      className="motion-enter space-y-4 p-4"
      style={enterStyle(enterIndex)}
    >
      <div className="space-y-1">
        <SectionHeading as="h2" variant="title" data-testid="gate-card-title">
          {formatNodeLabel(gate.nodeLabel)}
        </SectionHeading>
        <MetaLine data-testid="gate-card-meta">
          <Link
            to={`/runs/${gate.runId}`}
            data-testid="gate-card-run-link"
            className="min-w-0 text-primary underline underline-offset-2"
          >
            <TruncatedText>{gateRunTitle(gate)}</TruncatedText>
          </Link>
          {gate.iteration > 1 && <span>iteration {gate.iteration}</span>}
          {gate.waitingSince && <RelativeTime date={gate.waitingSince} prefix="waiting" addSuffix={false} />}
        </MetaLine>
      </div>

      {isEscalation ? (
        <EscalationGatePanel
          runId={gate.runId}
          escalation={gate.escalation}
          requiredArtifacts={gate.requiredArtifacts}
          decisionOptions={options}
          guidance={feedback}
          onGuidanceChange={setFeedback}
          onConfirm={handleSubmit}
          isPending={signalMutation.isPending}
          readOnly={!canOperate}
        />
      ) : (
        <>
          <StoryTaskDeletionList deletions={gate.storyTaskDeletions} />
          <StoryTaskBlockerCallout blockers={gate.storyTaskBlockers} />

          {gate.predecessorOutputs.length > 0 && (
            <div className="space-y-2">
              <SectionHeading as="h3" expanded={outputExpanded} onExpandedChange={setOutputExpanded}>
                Previous Step Output ({gate.predecessorOutputs.length})
              </SectionHeading>
              {outputExpanded &&
                gate.predecessorOutputs.map((pred, i) => (
                  <div key={pred.templateNodeId} className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-muted-foreground">{pred.label}</span>
                      {pred.result && (
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => setExpandedPredIdx(i)}
                          aria-label="Expand predecessor output"
                        >
                          <Maximize2 className="size-3.5" />
                        </Button>
                      )}
                    </div>
                    {pred.result ? (
                      <>
                        <MarkdownViewer content={pred.result} maxHeight="max-h-48" headingLevel={4} />
                        <PredecessorOutputDialog
                          nodeLabel={pred.label}
                          resultContent={pred.result}
                          open={expandedPredIdx === i}
                          onOpenChange={(open) => {
                            if (!open) setExpandedPredIdx(null);
                          }}
                        />
                      </>
                    ) : (
                      <p className="text-xs italic text-muted-foreground">No output available</p>
                    )}
                    {pred.nodeExecutionId && gate.requiredArtifacts == null && (
                      <ArtifactBrowser runId={gate.runId} execId={pred.nodeExecutionId} />
                    )}
                  </div>
                ))}
            </div>
          )}

          {gate.requiredArtifacts != null && gate.requiredArtifacts.length > 0 && (
            <ArtifactList runId={gate.runId} groups={gate.requiredArtifacts} />
          )}

          <ArchitectureHint runId={gate.runId} groups={gate.requiredArtifacts} />

          {gate.candidateBreakdown != null && (
            <RoadmapCandidateReview value={editedCandidates} onChange={setEditedCandidates} />
          )}
        </>
      )}

      {/* Feedback + Actions */}
      {!isEscalation && canOperate && (
        <div className="space-y-3">
          <Textarea
            data-testid="gate-card-feedback"
            placeholder="Provide feedback for the AI agent..."
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            disabled={signalMutation.isPending}
            className="min-h-[60px]"
            maxLength={MAX_GATE_FEEDBACK_LENGTH}
          />
          <FileUploadZone onFilesChange={setAttachmentFiles} disabled={signalMutation.isPending} />
          <OutsideWaitsConfirmDialog {...confirmation.dialog} testIdPrefix="gate-card" />
          <DecisionButtons
            options={options}
            onSubmit={confirmation.decide}
            isPending={signalMutation.isPending}
            feedback={feedback}
            testIdPrefix="gate-card"
          />
        </div>
      )}
    </Card>
  );
}
