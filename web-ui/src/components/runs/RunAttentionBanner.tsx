import { Button } from "@/components/ui/button";
import StatusCallout from "@/components/ui/StatusCallout";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { formatNodeLabel } from "@/lib/nodeLabel";
import { attentionKind, classifyActiveNodes, latestExecution } from "@/lib/runFocus";
import { primaryRunAction } from "@/lib/runActions";
import type { RunResponse } from "@/lib/types";

interface RunAttentionBannerProps {
  run: RunResponse;
  onSelectNode: (nodeId: string) => void;
  className?: string;
  style?: React.CSSProperties;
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
  // That button already says what this banner would say, so it stays only when it adds something.
  if (!failed && attention.length === 1 && headerReviews) return null;

  const sentence = failed ? (
    <>
      <span className="font-medium">{label} failed</span>
      {when && <>{" "}<RelativeTime date={when} /></>}
      {errorLine && ` — ${errorLine}`}
    </>
  ) : when ? (
    <>
      <span className="font-medium">{label} has been waiting for review for</span>
      {" "}<RelativeTime date={when} addSuffix={false} />
    </>
  ) : (
    <span className="font-medium">{label} is waiting for review</span>
  );

  // A space between flex items renders nothing, but keeps the text content (copy, and some screen
  // readers) from running the items together.
  return (
    <div data-testid="run-attention-banner" className={className} style={style}>
      <StatusCallout tone={failed ? "error" : "warning"} className="items-center px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 break-words">{sentence}</span>
          {more > 0 && <>{" "}<span>+{more} more</span></>}
          {!headerReviews && (
            <>
              {" "}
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
            </>
          )}
        </div>
      </StatusCallout>
    </div>
  );
}
