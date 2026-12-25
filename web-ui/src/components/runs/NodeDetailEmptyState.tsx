import { ListRow } from "@/components/ui/ListRow";
import { classifyActiveNodes } from "@/lib/runFocus";
import { formatNodeLabel } from "@/lib/nodeLabel";
import StoryTaskChecklist from "./StoryTaskChecklist";
import { isStoryRun } from "@/lib/storyRuns";
import type { RunResponse, SnapshotNode } from "@/lib/types";
import { SectionHeading } from "@/components/ui/SectionHeading";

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
      <div data-testid="node-detail-empty" className="text-sm text-muted-foreground">
        <h2 className="sr-only">Node details</h2>
        No graph snapshot.
      </div>
    );
  }

  const { attention, running } = classifyActiveNodes(run);

  return (
    <div data-testid="node-detail-empty" className="space-y-5 text-sm">
      <h2 className="sr-only">Node details</h2>
      <p className="pr-9 text-muted-foreground">Select a node in the graph to see its details.</p>
      {isStoryRun(run) && (
        <section className="space-y-1.5">
          <SectionHeading as="h3">Story Tasks</SectionHeading>
          <StoryTaskChecklist runId={run.id} />
        </section>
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
    <section className="space-y-1.5">
      <SectionHeading as="h3">{title}</SectionHeading>
      <ul className="space-y-1">
        {nodes.map((node) => (
          <li key={node.template_node_id}>
            <ListRow
              render={<button type="button" />}
              data-testid="node-detail-empty-item"
              data-node-id={node.template_node_id}
              className="w-full justify-start px-2.5 py-1.5 text-left text-sm"
              onClick={() => onSelectNode(node.template_node_id)}
            >
              {formatNodeLabel(node.label)}
            </ListRow>
          </li>
        ))}
      </ul>
    </section>
  );
}
