import { useState } from "react";
import { Maximize2, Pause, RotateCcw } from "lucide-react";
import { format, formatDuration, intervalToDuration } from "date-fns";
import type { RunResponse, NodeExecutionResponse, SnapshotNode } from "@/lib/types";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import MarkdownViewer from "@/components/ui/MarkdownViewer";
import { MetaLine } from "@/components/ui/MetaLine";
import { statusBadgeClass } from "@/lib/statusColors";
import { useRetryNode } from "@/hooks/useRuns";
import { retryTarget } from "@/lib/runActions";
import Authorized from "@/components/Authorized";
import { formatNodeLabel } from "@/lib/nodeLabel";
import ExecutionLogs from "./ExecutionLogs";
import HumanGatePanel from "./HumanGatePanel";
import FinalizingPanel from "./FinalizingPanel";
import { useGateStamps } from "@/hooks/useGateStamps";
import { latestStampFor } from "@/lib/gateStamps";
import { isFlowEdge } from "@/lib/edgeKinds";
import { useRefetchOnRoadmapEvents } from "@/hooks/useStoryRuns";
import { mergeMethodOf } from "@/lib/mergeOnApproval";
import ArtifactBrowser from "./ArtifactBrowser";
import ResultViewerDialog from "./ResultViewerDialog";
import PredecessorOutputDialog from "./PredecessorOutputDialog";
import { SectionHeading } from "@/components/ui/SectionHeading";

interface DetailPanelProps {
  run: RunResponse;
  nodeId: string; // template_node_id from the snapshot
}

function findSnapshotNode(
  run: RunResponse,
  nodeId: string
): SnapshotNode | undefined {
  return run.graphSnapshot?.nodes.find((n) => n.template_node_id === nodeId);
}

function findLatestExecution(
  run: RunResponse,
  nodeId: string
): NodeExecutionResponse | undefined {
  const executions = run.nodeExecutions
    .filter((ne) => ne.templateNodeId === nodeId)
    .sort((a, b) => b.iteration - a.iteration);
  return executions[0];
}

function parseLoopGroup(node: SnapshotNode): string | null {
  const overrides = node.config_overrides;
  if (!overrides) return null;
  const loopGroup = overrides.loop_group;
  return typeof loopGroup === "string" ? loopGroup : null;
}

function findPredecessorOutputs(
  run: RunResponse,
  nodeId: string
): { nodeLabel: string; result: string | null; execId: string | null }[] {
  if (!run.graphSnapshot) return [];
  const predecessorNodeIds = [
    ...new Set(
      run.graphSnapshot.edges
        .filter((e) => e.target_node_id === nodeId && isFlowEdge(e))
        .map((e) => e.source_node_id)
    ),
  ];

  return predecessorNodeIds.map((predId) => {
    const predNode = run.graphSnapshot!.nodes.find(
      (n) => n.template_node_id === predId
    );
    const predExec = run.nodeExecutions
      .filter((ne) => ne.templateNodeId === predId)
      .sort((a, b) => b.iteration - a.iteration)[0];
    return {
      nodeLabel: predNode?.label ?? predId,
      result: predExec?.result ?? null,
      execId: predExec?.id ?? null,
    };
  });
}

/**
 * Valid decision values for a human gate, read verbatim from the graph
 * snapshot's server-computed `decision_options` field (the same
 * `DecisionOptionsResolver` result that backs `PendingGateResponse.decisionOptions`):
 * the node's outgoing edge conditions, without `blocked` on a human node.
 * Not re-derived here — an edges-only re-derivation would surface the plan
 * gate's own `blocked` edge as a button.
 */
function findDecisionOptions(run: RunResponse, nodeId: string): string[] {
  return findSnapshotNode(run, nodeId)?.decision_options ?? [];
}

/**
 * Pick the decision string that triggered the current gate. The trigger is the
 * decision on the most-recent completed predecessor execution (e.g. the latest
 * Spec Review iteration before Approve Spec & Plan fires). Used to render
 * trigger-aware UI variants in the human gate.
 */
function findTriggerDecision(run: RunResponse, nodeId: string): string | null {
  if (!run.graphSnapshot) return null;
  const predecessorNodeIds = run.graphSnapshot.edges
    .filter((e) => e.target_node_id === nodeId && isFlowEdge(e))
    .map((e) => e.source_node_id);
  const predExecs = run.nodeExecutions
    .filter((ne) => predecessorNodeIds.includes(ne.templateNodeId))
    .filter((ne) => ne.decision != null)
    .sort((a, b) => {
      const at = a.completedAt ? new Date(a.completedAt).getTime() : 0;
      const bt = b.completedAt ? new Date(b.completedAt).getTime() : 0;
      return bt - at;
    });
  return predExecs[0]?.decision ?? null;
}

const EXECUTOR_LABEL: Record<SnapshotNode["executor_type"], string> = {
  ai: "Agent",
  human: "Human",
  both: "Agent and human",
  script: "Script",
};

function ranFor(exec: NodeExecutionResponse): string | null {
  if (!exec.startedAt || !exec.completedAt) return null;
  const start = new Date(exec.startedAt);
  const end = new Date(exec.completedAt);
  return formatDuration(intervalToDuration({ start, end })) || "0 seconds";
}

/* ---------- Sub-panels ---------- */

function FinalizingGate({ runId, gateLabel }: { runId: string; gateLabel: string }) {
  const { data: stamps } = useGateStamps(runId);
  return <FinalizingPanel stamp={latestStampFor(stamps, gateLabel)} />;
}

function PendingNodeInfo({ node }: { node: SnapshotNode }) {
  const hasDefinition = !!node.effort || node.timeout_seconds != null || node.is_entrypoint;
  return (
    <div className="space-y-5">
      {hasDefinition && (
        <section className="space-y-1.5">
          <SectionHeading as="h3">Node Definition</SectionHeading>

          <div className="space-y-2 text-sm">
            {node.effort && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Effort</span>
                <Badge variant="secondary">Effort: {node.effort}</Badge>
              </div>
            )}

            {node.timeout_seconds != null && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Timeout</span>
                <span>{node.timeout_seconds}s</span>
              </div>
            )}

            {node.is_entrypoint && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Entrypoint</span>
                <Badge variant="secondary">Yes</Badge>
              </div>
            )}
          </div>
        </section>
      )}

      {node.prompt_template && (
        <section className="space-y-1.5">
          <SectionHeading as="h3">Prompt Template</SectionHeading>
          <Card render={<pre />} className="max-h-48 overflow-auto p-3 text-xs whitespace-pre-wrap">
            {node.prompt_template}
          </Card>
        </section>
      )}

      {node.config_overrides && Object.keys(node.config_overrides).length > 0 && (
        <section className="space-y-1.5">
          <SectionHeading as="h3">Config Overrides</SectionHeading>
          <Card render={<pre />} className="max-h-32 overflow-auto p-3 text-xs whitespace-pre-wrap">
            {JSON.stringify(node.config_overrides, null, 2)}
          </Card>
        </section>
      )}
    </div>
  );
}

function RetryButton({ runId, nodeExecId }: { runId: string; nodeExecId: string }) {
  const retryMutation = useRetryNode(runId);
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => retryMutation.mutate(nodeExecId)}
      disabled={retryMutation.isPending}
      className="w-full"
    >
      <RotateCcw className="size-3.5" data-icon="inline-start" />
      {retryMutation.isPending ? "Retrying..." : "Retry this node"}
    </Button>
  );
}

function CompletedPanel({
  run,
  exec,
  nodeLabel,
  predecessorOutputs = [],
}: {
  run: RunResponse;
  exec: NodeExecutionResponse;
  nodeLabel: string;
  predecessorOutputs?: { nodeLabel: string; result: string | null }[];
}) {
  const [resultDialogOpen, setResultDialogOpen] = useState(false);
  const [expandedPredIdx, setExpandedPredIdx] = useState<number | null>(null);
  return (
    <div className="space-y-5">
      {/* Predecessor output (for human gates) */}
      {predecessorOutputs.length > 0 && (
        <>
          {predecessorOutputs.map((pred, i) => (
            <section key={i} className="space-y-1.5">
              <div className="flex items-center justify-between">
                <SectionHeading as="h3">
                  {predecessorOutputs.length > 1 ? `Input from ${pred.nodeLabel}` : "Previous Step Output"}
                </SectionHeading>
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
                  <MarkdownViewer content={pred.result} maxHeight="max-h-72" headingLevel={4} />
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
            </section>
          ))}
        </>
      )}

      {/* Result or Error */}
      {exec.status === "failed" && exec.errorMessage && (
        <section className="space-y-1.5" data-testid="detail-node-error">
          <SectionHeading as="h3" className="text-foreground">
            Error
          </SectionHeading>
          <Card
            render={<pre />}
            className="max-h-32 overflow-auto bg-tint-status-error p-3 text-xs whitespace-pre-wrap text-foreground"
          >
            {exec.errorMessage}
          </Card>
        </section>
      )}

      {exec.status === "failed" && run.status === "awaiting_retry" && retryTarget(run)?.nodeExecId !== exec.id && (
        <Authorized require="canOperate">
          <RetryButton runId={run.id} nodeExecId={exec.id} />
        </Authorized>
      )}

      {exec.result && (
        <section className="space-y-1.5">
          <div className="flex items-center justify-between">
            <SectionHeading as="h3">Result</SectionHeading>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => setResultDialogOpen(true)}
              aria-label="Expand result"
            >
              <Maximize2 className="size-3.5" />
            </Button>
          </div>
          <MarkdownViewer content={exec.result} maxHeight="max-h-48" headingLevel={4} />
          <ResultViewerDialog
            nodeLabel={nodeLabel}
            resultContent={exec.result}
            open={resultDialogOpen}
            onOpenChange={setResultDialogOpen}
          />
        </section>
      )}

      {/* Artifacts */}
      <ArtifactBrowser runId={run.id} execId={exec.id} expiredAt={run.artifactsExpiredAt} headingAs="h3" />

      {/* Logs */}
      <section className="space-y-1.5">
        <SectionHeading as="h3">Logs</SectionHeading>
        <ExecutionLogs runId={run.id} nodeExecId={exec.id} isActive={false} />
      </section>
    </div>
  );
}

/* ---------- Main component ---------- */

export default function DetailPanel({ run, nodeId }: DetailPanelProps) {
  const snapshotNode = findSnapshotNode(run, nodeId);
  const latestExec = findLatestExecution(run, nodeId);
  useRefetchOnRoadmapEvents(
    ["runs", run.id],
    latestExec?.status === "awaiting_human" && latestExec.storyTaskDeletions != null
  );

  if (!snapshotNode) {
    return (
      <div className="text-sm text-muted-foreground">
        Node not found in graph snapshot.
      </div>
    );
  }

  const status = latestExec?.status ?? "pending";
  const loopGroup = parseLoopGroup(snapshotNode);
  const mergeMethod = mergeMethodOf(snapshotNode);

  return (
    <div data-testid="detail-panel" className="flex flex-col gap-5">
      {/* The docked panel's ✕ sits over the top-right corner; pr-9 keeps the title clear of it. */}
      <header className="flex flex-col gap-1.5 pr-9">
        <div className="flex flex-wrap items-center gap-2">
          <h2
            data-testid="detail-node-label"
            data-label={snapshotNode.label}
            tabIndex={-1}
            className="break-words text-base font-[650]"
          >
            {formatNodeLabel(snapshotNode.label)}
          </h2>
          <Badge data-testid="detail-node-status" className={statusBadgeClass(status)}>
            {status === "paused" && <Pause aria-hidden="true" data-icon="inline-start" />}
            <span>{status.replace(/_/g, " ")}</span>
          </Badge>
        </div>
        <MetaLine data-testid="detail-node-meta">
          {EXECUTOR_LABEL[snapshotNode.executor_type]}
          {latestExec && latestExec.iteration > 1 && `Iteration ${latestExec.iteration}`}
          {latestExec?.startedAt && `Started ${format(new Date(latestExec.startedAt), "MMM d, HH:mm:ss")}`}
          {latestExec && ranFor(latestExec) && `Ran ${ranFor(latestExec)}`}
          {latestExec?.podName && <span className="font-mono">{latestExec.podName}</span>}
        </MetaLine>
      </header>

      {/* Content */}
      <div className="@container">
        {status === "awaiting_human" && latestExec && (
          <HumanGatePanel
            // Keyed by node execution id so switching the selected node in a run with
            // multiple simultaneously-`awaiting_human` nodes (parallel DAG branches)
            // remounts the panel instead of reusing it. Without this, React preserves
            // the previous node's local state — including `editedCandidates` — across
            // the prop swap, so a reviewer who edits node A's breakdown then selects
            // node B would silently submit node A's edits against node B's decision.
            key={latestExec.id}
            runId={run.id}
            nodeExecId={latestExec.id}
            loopGroup={loopGroup}
            nodeLabel={snapshotNode.label}
            predecessorOutputs={
              latestExec.requiredArtifacts != null
                ? undefined
                : findPredecessorOutputs(run, nodeId)
            }
            requiredArtifacts={latestExec.requiredArtifacts ?? null}
            candidateBreakdown={latestExec.candidateBreakdown ?? null}
            nodeResult={latestExec.result}
            triggerDecision={findTriggerDecision(run, nodeId)}
            decisionOptions={findDecisionOptions(run, nodeId)}
            escalation={latestExec.escalation}
            mergeOnApproval={
              mergeMethod != null
                ? { method: mergeMethod, pullRequests: run.pullRequests ?? [] }
                : null
            }
            storyTaskDeletions={latestExec.storyTaskDeletions}
            storyTaskBlockers={latestExec.storyTaskBlockers}
          />
        )}

        {status === "finalizing" && <FinalizingGate runId={run.id} gateLabel={snapshotNode.label} />}

        {status === "running" && latestExec && (
          <section className="space-y-1.5">
            <SectionHeading as="h3">Live Logs</SectionHeading>
            <ExecutionLogs
              runId={run.id}
              nodeExecId={latestExec.id}
              isActive={true}
            />
          </section>
        )}

        {(status === "completed" || status === "failed") && latestExec && (
          <CompletedPanel
            run={run}
            exec={latestExec}
            nodeLabel={snapshotNode.label}
            predecessorOutputs={
              snapshotNode.executor_type === "human"
                ? findPredecessorOutputs(run, nodeId)
                : undefined
            }
          />
        )}

        {status === "pending" && <PendingNodeInfo node={snapshotNode} />}
      </div>
    </div>
  );
}
