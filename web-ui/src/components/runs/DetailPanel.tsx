import { useState } from "react";
import { Clock, AlertCircle, CheckCircle, Info, Maximize2, Pause, RotateCcw, X } from "lucide-react";
import { format } from "date-fns";
import type { RunResponse, NodeExecutionResponse, SnapshotNode } from "@/lib/types";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import MarkdownViewer from "@/components/ui/MarkdownViewer";
import { statusBadgeClass, STATUS_TONE_CLASSES } from "@/lib/statusColors";
import { cn } from "@/lib/utils";
import { useRetryNode } from "@/hooks/useRuns";
import Authorized from "@/components/Authorized";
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

interface DetailPanelProps {
  run: RunResponse;
  nodeId: string; // template_node_id from the snapshot
  onClose?: () => void; // optional; when provided, renders a close button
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

function StatusIcon({ status }: { status: string }) {
  switch (status) {
    case "completed":
      return <CheckCircle className={cn("h-4 w-4", STATUS_TONE_CLASSES.success.text)} />;
    case "failed":
      return <AlertCircle className={cn("h-4 w-4", STATUS_TONE_CLASSES.error.text)} />;
    case "running":
    case "finalizing":
      return <Clock className={cn("h-4 w-4", STATUS_TONE_CLASSES.info.text)} />;
    default:
      return <Info className="h-4 w-4 text-muted-foreground" />;
  }
}

/* ---------- Sub-panels ---------- */

function FinalizingGate({ runId, gateLabel }: { runId: string; gateLabel: string }) {
  const { data: stamps } = useGateStamps(runId);
  return <FinalizingPanel stamp={latestStampFor(stamps, gateLabel)} />;
}

function PendingNodeInfo({ node }: { node: SnapshotNode }) {
  return (
    <div className="space-y-3">
      <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        Node Definition
      </h4>

      <div className="space-y-2 text-sm">
        <div className="flex justify-between">
          <span className="text-muted-foreground">Executor type</span>
          <Badge variant="outline">{node.executor_type}</Badge>
        </div>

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

      {node.prompt_template && (
        <>
          <Separator />
          <div className="space-y-1.5">
            <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Prompt Template
            </h4>
            <Card render={<pre />} className="max-h-48 overflow-auto p-3 text-xs whitespace-pre-wrap">
              {node.prompt_template}
            </Card>
          </div>
        </>
      )}

      {node.config_overrides && Object.keys(node.config_overrides).length > 0 && (
        <>
          <Separator />
          <div className="space-y-1.5">
            <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Config Overrides
            </h4>
            <Card render={<pre />} className="max-h-32 overflow-auto p-3 text-xs whitespace-pre-wrap">
              {JSON.stringify(node.config_overrides, null, 2)}
            </Card>
          </div>
        </>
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
    <div className="space-y-4">
      {/* Execution info */}
      <div className="space-y-2 text-sm">
        {exec.startedAt && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">Started</span>
            <span>{format(new Date(exec.startedAt), "MMM d, HH:mm:ss")}</span>
          </div>
        )}
        {exec.completedAt && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">Completed</span>
            <span>{format(new Date(exec.completedAt), "MMM d, HH:mm:ss")}</span>
          </div>
        )}
        {exec.podName && (
          <div className="flex justify-between">
            <span className="text-muted-foreground">Pod</span>
            <span className="font-mono text-xs">{exec.podName}</span>
          </div>
        )}
      </div>

      <Separator />

      {/* Predecessor output (for human gates) */}
      {predecessorOutputs.length > 0 && (
        <>
          {predecessorOutputs.map((pred, i) => (
            <div key={i} className="space-y-1.5">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  {predecessorOutputs.length > 1 ? `Input from ${pred.nodeLabel}` : "Previous Step Output"}
                </h4>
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
            </div>
          ))}
          <Separator />
        </>
      )}

      {/* Result or Error */}
      {exec.status === "failed" && exec.errorMessage && (
        <div className="space-y-1.5" data-testid="detail-node-error">
          <h4 className="text-xs font-medium uppercase tracking-wide text-foreground">
            Error
          </h4>
          <Card
            render={<pre />}
            className="max-h-32 overflow-auto bg-tint-status-error p-3 text-xs whitespace-pre-wrap text-foreground"
          >
            {exec.errorMessage}
          </Card>
        </div>
      )}

      {exec.status === "failed" && run.status === "awaiting_retry" && (
        <Authorized require="canOperate">
          <RetryButton runId={run.id} nodeExecId={exec.id} />
        </Authorized>
      )}

      {exec.result && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Result
            </h4>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => setResultDialogOpen(true)}
              aria-label="Expand result"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </Button>
          </div>
          <MarkdownViewer content={exec.result} maxHeight="max-h-48" />
          <ResultViewerDialog
            nodeLabel={nodeLabel}
            resultContent={exec.result}
            open={resultDialogOpen}
            onOpenChange={setResultDialogOpen}
          />
        </div>
      )}

      {/* Artifacts */}
      <ArtifactBrowser runId={run.id} execId={exec.id} expiredAt={run.artifactsExpiredAt} />

      <Separator />

      {/* Logs */}
      <div className="space-y-1.5">
        <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Logs
        </h4>
        <ExecutionLogs runId={run.id} nodeExecId={exec.id} isActive={false} />
      </div>
    </div>
  );
}

/* ---------- Main component ---------- */

export default function DetailPanel({ run, nodeId, onClose }: DetailPanelProps) {
  const snapshotNode = findSnapshotNode(run, nodeId);
  const latestExec = findLatestExecution(run, nodeId);
  useRefetchOnRoadmapEvents(
    ["runs", run.id],
    latestExec?.status === "awaiting_human" && latestExec.storyTaskDeletions != null
  );

  if (!snapshotNode) {
    return (
      <div className="p-4 text-sm text-muted-foreground">
        Node not found in graph snapshot.
      </div>
    );
  }

  const status = latestExec?.status ?? "pending";
  const loopGroup = parseLoopGroup(snapshotNode);
  const mergeMethod = mergeMethodOf(snapshotNode);

  return (
    <div data-testid="detail-panel" className="flex h-full flex-col overflow-hidden">
      {/* Header */}
      <div className="border-b px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <StatusIcon status={status} />
            <h2 data-testid="detail-node-label" className="break-words text-sm font-semibold">
              {snapshotNode.label}
            </h2>
          </div>
          {onClose && (
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={onClose}
              data-testid="detail-panel-close-button"
              aria-label="Close node details"
            >
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
        <div className="mt-1.5 flex items-center gap-2">
          <Badge data-testid="detail-node-status" className={statusBadgeClass(status)}>
            {status === "paused" && <Pause aria-hidden="true" data-icon="inline-start" />}
            <span>{status}</span>
          </Badge>
          {latestExec && latestExec.iteration > 1 && (
            <Badge variant="outline">Iteration {latestExec.iteration}</Badge>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="@container flex-1 overflow-y-auto p-4">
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
            iteration={latestExec.iteration}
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
          <div className="space-y-4">
            <div className="space-y-2 text-sm">
              {latestExec.startedAt && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Started</span>
                  <span>
                    {format(new Date(latestExec.startedAt), "MMM d, HH:mm:ss")}
                  </span>
                </div>
              )}
              {latestExec.podName && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Pod</span>
                  <span className="font-mono text-xs">{latestExec.podName}</span>
                </div>
              )}
            </div>
            <Separator />
            <div className="space-y-1.5">
              <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Live Logs
              </h4>
              <ExecutionLogs
                runId={run.id}
                nodeExecId={latestExec.id}
                isActive={true}
              />
            </div>
          </div>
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
