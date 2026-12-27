import { ExternalLink, GitPullRequest } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { SectionHeading } from "@/components/ui/SectionHeading";
import type { RunPullRequestResponse } from "@/lib/types";
import { pullRequestLabel, pullRequestStatus, type PullRequestStatus } from "@/lib/mergeOnApproval";
import { STATUS_TONE_CLASSES } from "@/lib/statusColors";
import { cn } from "@/lib/utils";

const STATUS_LABEL: Record<Exclude<PullRequestStatus, "unknown">, string> = {
  merged: "Merged",
  open: "Open",
  closed: "Closed",
};

const STATUS_BADGE_CLASS: Record<Exclude<PullRequestStatus, "unknown">, string> = {
  merged: STATUS_TONE_CLASSES.success.badge,
  open: STATUS_TONE_CLASSES.info.badge,
  closed: STATUS_TONE_CLASSES.neutral.badge,
};

/** A pull request's state (Open, Merged, Closed); nothing when GitHub has not said. */
export function PullRequestStateBadge({ pullRequest }: { pullRequest: RunPullRequestResponse }) {
  const status = pullRequestStatus(pullRequest);
  if (status === "unknown") return null;
  return (
    <Badge data-testid="pull-request-state" className={STATUS_BADGE_CLASS[status]}>
      {STATUS_LABEL[status]}
    </Badge>
  );
}

interface PullRequestLinksProps {
  pullRequests: RunPullRequestResponse[];
  /**
   * `"list"` (default) is a block with a heading and a companion-count footer. `"inline"`
   * is a bare run of chips for the run header's meta line: the repo and an arrow, named by the full title,
   * with no heading, footer or state badge (Details carries the state).
   */
  variant?: "list" | "inline";
}

export default function PullRequestLinks({ pullRequests, variant = "list" }: PullRequestLinksProps) {
  if (pullRequests.length === 0) return null;

  const isInline = variant === "inline";

  return (
    <div
      className={isInline ? "flex flex-wrap gap-1.5" : "flex flex-col gap-2"}
      data-testid="pull-request-links"
    >
      {!isInline && (
        <div className="flex items-center gap-2">
          <GitPullRequest
            className="size-4 text-muted-foreground"
            aria-hidden="true"
          />
          <SectionHeading as="h3">Pull Requests</SectionHeading>
        </div>
      )}
      <div className={isInline ? "contents" : "flex flex-wrap gap-2"}>
        {pullRequests.map((pr) => {
          const label = pullRequestLabel(pr);
          const status = pullRequestStatus(pr);
          return (
            <a
              key={pr.id}
              href={pr.prUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={label}
              aria-label={
                status === "unknown"
                  ? `${pr.repoName ?? "repo"}: Open ${label} on GitHub`
                  : `${pr.repoName ?? "repo"}: Open ${label} on GitHub (${STATUS_LABEL[status].toLowerCase()})`
              }
              data-testid="pull-request-link"
              className={cn(
                "flex min-w-0 items-center gap-1.5 rounded-md bg-wash hover:bg-wash-strong",
                isInline
                  ? "max-w-xs px-2 py-1 text-xs"
                  : "w-full max-w-full px-2.5 py-1.5 text-sm sm:w-auto sm:max-w-md",
              )}
            >
              <span className={cn("truncate font-mono text-muted-foreground", !isInline && "max-w-[40%] shrink-0")}>
                {pr.repoName ?? "repo"}
              </span>
              {!isInline && <span className="min-w-0 flex-1 truncate">{label}</span>}
              {!isInline && <PullRequestStateBadge pullRequest={pr} />}
              <ExternalLink
                className="size-3 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            </a>
          );
        })}
      </div>
      {!isInline && pullRequests.length > 1 && (
        <p className="text-xs text-muted-foreground">
          {pullRequests.length} companion PRs linked to this run
        </p>
      )}
    </div>
  );
}
