import { Card } from "@/components/ui/card";
import { classifyActiveNodes } from "@/lib/runFocus";
import { formatNodeLabel } from "./DagNode";
import StoryTaskChecklist from "./StoryTaskChecklist";
import { isStoryRun } from "@/lib/storyRuns";
import type { RunResponse, SnapshotNode } from "@/lib/types";

interface NodeDetailEmptyStateProps {
  run: RunResponse;
  onSelectNode: (nodeId: string) => void;
}

/**
 * What the docked panel/sheet shows when no node is selected — a hint, plus
 * shortcuts to whatever needs attention or is currently running, so the panel
 * is never simply blank while something is actually happening in the run.
 */
export default function NodeDetailEmptyState({ run, onSelectNode }: NodeDetailEmptyStateProps) {
  if (!run.graphSnapshot) {
    return (
      <div data-testid="node-detail-empty" className="p-4 text-sm text-muted-foreground">
        No graph snapshot.
      </div>
    );
  }

  const { attention, running } = classifyActiveNodes(run);

  return (
    <div data-testid="node-detail-empty" className="space-y-4 p-4 text-sm">
      <p className="text-muted-foreground">Select a node in the graph to see its details.</p>
      {isStoryRun(run) && (
        <div className="space-y-1.5">
          <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Story Tasks</h4>
          <StoryTaskChecklist runId={run.id} />
        </div>
      )}
      <NodeShortcutSection title="Needs attention" nodes={attention} onSelectNode={onSelectNode} />
      <NodeShortcutSection title="Running" nodes={running} onSelectNode={onSelectNode} />
    </div>
  );
}

interface NodeShortcutSectionProps {
  title: string;
  nodes: SnapshotNode[];
  onSelectNode: (nodeId: string) => void;
}

function NodeShortcutSection({ title, nodes, onSelectNode }: NodeShortcutSectionProps) {
  if (nodes.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h4>
      <ul className="space-y-1">
        {nodes.map((node) => (
          <li key={node.template_node_id}>
            <Card
              interactive
              render={<button type="button" />}
              data-testid="node-detail-empty-item"
              data-node-id={node.template_node_id}
              className="w-full px-2.5 py-1.5 text-left"
              onClick={() => onSelectNode(node.template_node_id)}
            >
              {formatNodeLabel(node.label)}
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}
