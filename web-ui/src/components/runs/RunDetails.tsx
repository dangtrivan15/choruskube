import { useEffect, useRef, useState } from "react";
import { Bot, Copy } from "lucide-react";
import { Link } from "react-router";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { PopoverContent } from "@/components/ui/popover";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { SpecVersionNote } from "./RunSummary";
import { PullRequestStateBadge } from "./PullRequestLinks";
import { pullRequestLabel } from "@/lib/mergeOnApproval";
import type { RunResponse } from "@/lib/types";

function Fact({ label, children, ...rest }: { label: string; children: React.ReactNode; "data-testid"?: string }) {
  return (
    <div className="flex items-start gap-2 text-xs" {...rest}>
      <span className="w-20 shrink-0 pt-px text-muted-foreground">{label}{" "}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/**
 * The run id with a copy button. Where the Clipboard API is absent or refuses (a page served over plain
 * http on a LAN address has none), the id is selected instead, so the person can copy it by hand.
 */
function RunId({ id }: { id: string }) {
  const idRef = useRef<HTMLSpanElement>(null);
  const [outcome, setOutcome] = useState<"copied" | "selected" | null>(null);

  useEffect(() => {
    if (outcome === null) return;
    const timer = setTimeout(() => setOutcome(null), 3000);
    return () => clearTimeout(timer);
  }, [outcome]);

  const selectId = () => {
    const node = idRef.current;
    if (!node) return;
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    setOutcome("selected");
  };

  const copy = () => {
    if (!navigator.clipboard) return selectId();
    navigator.clipboard.writeText(id).then(() => setOutcome("copied"), selectId);
  };

  return (
    <>
      <div className="flex items-center gap-1">
        <span ref={idRef} className="min-w-0 flex-1 break-all font-mono">{id}</span>
        <Button type="button" variant="ghost" size="icon-xs" aria-label="Copy run id" onClick={copy}>
          <Copy />
        </Button>
      </div>
      <p role="status" className="text-muted-foreground">
        {outcome === "copied" && "Copied"}
        {outcome === "selected" && "Couldn't copy: the id is selected, copy it yourself"}
      </p>
    </>
  );
}

/** The run's facts that the meta line leaves out: the content of its Details popover. */
export default function RunDetails({
  run,
  onOpenRequest,
  onOpenStoryTasks,
}: {
  run: RunResponse;
  onOpenRequest: () => void;
  /** Given for a story run: opens the list of its Tasks, which the meta line shows only while some are unmerged. */
  onOpenStoryTasks?: () => void;
}) {
  const began = run.startedAt ?? run.createdAt;
  const pullRequests = run.pullRequests ?? [];

  return (
    <PopoverContent aria-label="Run details" data-testid="run-details-popover" className="space-y-3">
      <Fact label="Template">{run.templateName}</Fact>
      <Fact label="Run id">
        <RunId id={run.id} />
      </Fact>
      <Fact label={run.startedAt ? "Started" : "Created"} data-testid="run-details-started">
        <time dateTime={began}>{format(new Date(began), "MMM d, yyyy 'at' HH:mm")}</time>
        {" · "}
        <RelativeTime date={began} />
      </Fact>
      {run.autopilotId != null && (
        <Fact label="Started by">
          <Link to="/autopilot" className="inline-flex items-center gap-1 underline">
            <Bot className="size-3" aria-hidden="true" />
            Autopilot
          </Link>
        </Fact>
      )}
      {run.storySpecVersion != null && (
        <Fact label="Spec">
          <SpecVersionNote version={run.storySpecVersion} className="text-foreground" />
        </Fact>
      )}
      {pullRequests.length > 0 && (
        <Fact label="Pull requests">
          <ul className="space-y-1.5">
            {pullRequests.map((pr) => (
              <li key={pr.id}>
                <a href={pr.prUrl} target="_blank" rel="noopener noreferrer" className="underline">
                  <span className="font-mono text-muted-foreground">{pr.repoName ?? "repo"}</span>{" "}
                  {pullRequestLabel(pr)}
                </a>{" "}
                <PullRequestStateBadge pullRequest={pr} />
              </li>
            ))}
          </ul>
        </Fact>
      )}
      {(onOpenStoryTasks || run.promptText) && (
        <div className="flex gap-3">
          {onOpenStoryTasks && (
            <Button
              type="button"
              variant="link"
              size="xs"
              className="h-auto px-0"
              data-testid="run-details-story-tasks"
              aria-haspopup="dialog"
              onClick={onOpenStoryTasks}
            >
              Story Tasks
            </Button>
          )}
          {run.promptText && (
            <Button
              type="button"
              variant="link"
              size="xs"
              className="h-auto px-0"
              data-testid="run-summary-prompt"
              aria-haspopup="dialog"
              onClick={onOpenRequest}
            >
              Request
            </Button>
          )}
        </div>
      )}
    </PopoverContent>
  );
}
