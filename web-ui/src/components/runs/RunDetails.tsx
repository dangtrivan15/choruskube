import { Bot, Copy } from "lucide-react";
import { Link } from "react-router";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { PopoverContent } from "@/components/ui/popover";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { SpecVersionNote } from "./RunSummary";
import type { RunResponse } from "@/lib/types";

function Fact({ label, children, ...rest }: { label: string; children: React.ReactNode; "data-testid"?: string }) {
  return (
    <div className="flex items-start gap-2 text-xs" {...rest}>
      <span className="w-20 shrink-0 pt-px text-muted-foreground">{label}{" "}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** The run's facts that the meta line leaves out: the content of its Details popover. */
export default function RunDetails({ run, onOpenRequest }: { run: RunResponse; onOpenRequest: () => void }) {
  const began = run.startedAt ?? run.createdAt;
  const pullRequests = run.pullRequests ?? [];

  return (
    <PopoverContent aria-label="Run details" data-testid="run-details-popover" className="space-y-3">
      <Fact label="Template">{run.templateName}</Fact>
      <Fact label="Run id">
        <div className="flex items-center gap-1">
          <span className="min-w-0 flex-1 break-all font-mono">{run.id}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Copy run id"
            onClick={() => void navigator.clipboard?.writeText(run.id)}
          >
            <Copy />
          </Button>
        </div>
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
                  {pr.title ?? `PR #${pr.prNumber ?? ""}`}
                </a>
              </li>
            ))}
          </ul>
        </Fact>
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
    </PopoverContent>
  );
}
