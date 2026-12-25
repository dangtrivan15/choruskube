import { format, formatDistanceToNow } from "date-fns";
import { Button } from "@/components/ui/button";
import StatusCallout from "@/components/ui/StatusCallout";
import { formatNodeLabel } from "./DagNode";
import { attentionKind, classifyActiveNodes, latestExecution } from "@/lib/runFocus";
import { primaryRunAction } from "@/lib/runActions";
import type { RunResponse } from "@/lib/types";

interface RunAttentionBannerProps {
  run: RunResponse;
  onSelectNode: (nodeId: string) => void;
  className?: string;
  style?: React.CSSProperties;
}

function Since({ iso, prefix }: { iso: string; prefix?: string }) {
  const date = new Date(iso);
  return (
    <time dateTime={iso} title={format(date, "MMM d, HH:mm:ss")}>
      {prefix}
      {formatDistanceToNow(date, { addSuffix: true })}
    </time>
  );
}

/** Why the run needs a person, above the graph. All its text is foreground or primary ink. */
export default function RunAttentionBanner({ run, onSelectNode, className, style }: RunAttentionBannerProps) {
  const attention = classifyActiveNodes(run).attention;
  const node = attention[0];
  if (!node) return null;
  const nodeId = node.template_node_id;
  const kind = attentionKind(run, nodeId);
  if (!kind) return null;

  const exec = latestExecution(run, nodeId);
  const label = formatNodeLabel(node.label);
  const failed = kind === "failed";
  const errorLine = failed ? exec?.errorMessage?.split("\n")[0].trim() : undefined;
  const when = failed ? exec?.completedAt : exec?.startedAt;
  const more = attention.length - 1;

  // The header's Review button is the one way into this gate when it points at the same node.
  const action = primaryRunAction(run);
  const headerReviews = action?.kind === "review" && action.target.nodeId === nodeId;

  return (
    <div data-testid="run-attention-banner" className={className} style={style}>
      <StatusCallout tone={failed ? "error" : "warning"} className="items-center px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium">{failed ? `${label} failed` : `${label} is waiting for review`}</span>
          {when && (failed ? <Since iso={when} /> : <Since iso={when} prefix="since " />)}
          {errorLine && <span className="min-w-0 break-words">{`— ${errorLine}`}</span>}
          {more > 0 && <span>+{more} more</span>}
          {!headerReviews && (
            <Button
              type="button"
              variant="link"
              size="xs"
              className="h-auto px-0"
              data-testid="run-attention-button"
              onClick={() => onSelectNode(nodeId)}
            >
              {failed ? "View logs" : "Review"}
            </Button>
          )}
        </div>
      </StatusCallout>
    </div>
  );
}
