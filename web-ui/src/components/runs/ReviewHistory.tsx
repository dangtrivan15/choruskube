import { useEffect, useRef, useState } from "react";
import { format } from "date-fns";
import { useReviewHistory } from "@/hooks/useRuns";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { InlineLoading, ListState, listStatus } from "@/components/ui/ListState";
import { cn } from "@/lib/utils";
import ReviewDetailDialog, { decisionBadgeClass } from "./ReviewDetailDialog";
import type { ReviewHistoryResponse } from "@/lib/types";
import { STATUS_TONE_CLASSES } from "@/lib/statusColors";
import { SectionHeading } from "@/components/ui/SectionHeading";

/** Character threshold above which we show a "View full review" button. */
const CONTENT_TRUNCATION_THRESHOLD = 150;

/**
 * Extract displayable content from a review entry.
 * After V10, feedback was folded into `result`, so that's our content source.
 */
function getReviewContent(review: ReviewHistoryResponse): string | null {
  return review.result || null;
}

/**
 * Short badge label: use nodeLabel from the API, fall back to reviewerType.
 * Decision is a routing signal — shown separately as a colored badge.
 */
function getNodeLabel(review: ReviewHistoryResponse): string {
  return review.nodeLabel || review.reviewerType;
}

/** Whether the decision is meaningful to display (not null/empty/no_decision). */
function hasDisplayableDecision(review: ReviewHistoryResponse): boolean {
  return !!review.decision && review.decision !== "no_decision";
}

function timeOf(review: ReviewHistoryResponse): number {
  const time = Date.parse(review.timestamp);
  return Number.isNaN(time) ? Infinity : time;
}

interface ReviewHistoryProps {
  runId: string;
  loopGroup: string | null;
}

export default function ReviewHistory({ runId, loopGroup }: ReviewHistoryProps) {
  const [isExpanded, setIsExpanded] = useState(true);
  const [showEarlier, setShowEarlier] = useState(false);
  const [selectedReview, setSelectedReview] =
    useState<ReviewHistoryResponse | null>(null);
  const firstRevealedRef = useRef<HTMLDivElement>(null);
  const historyQuery = useReviewHistory(runId, loopGroup);
  const { data: history, refetch } = historyQuery;

  // The button that revealed them unmounts; focus must land inside the panel or Escape would close it.
  useEffect(() => {
    if (showEarlier) firstRevealedRef.current?.focus();
  }, [showEarlier]);

  if (!loopGroup) {
    return null;
  }

  const status = listStatus(historyQuery, !history || history.length === 0);
  if (status === "loading" || status === "empty") {
    return (
      <ListState
        status={status}
        loading={<InlineLoading label="Loading review history..." className="justify-center" />}
        empty={{ variant: "inline", className: "py-2", title: "No prior reviews for this loop group." }}
      />
    );
  }

  if (status === "error" || !history) {
    return (
      <div className="space-y-1">
        <SectionHeading as="h3">Review History</SectionHeading>
        <ListState
          status="error"
          error="Failed to load review history."
          onRetry={() => refetch()}
        />
      </div>
    );
  }

  // The API's order is not relied on: newest first by timestamp, and an entry without one has not
  // finished, so it is the present.
  const ordered = [...history].sort((a, b) => timeOf(b) - timeOf(a));
  const earlier = ordered.length - 1;
  const shown = showEarlier ? ordered : ordered.slice(0, 1);

  return (
    <div className="space-y-1">
      <SectionHeading as="h3" expanded={isExpanded} onExpandedChange={setIsExpanded}>
        Review History ({history.length})
      </SectionHeading>

      {isExpanded && (
        <div className="relative ml-2 overflow-x-hidden border-l pl-4 pt-1">
          {shown.map((review, index) => {
            const nodeLabel = getNodeLabel(review);
            const content = getReviewContent(review);
            const showDecision = hasDisplayableDecision(review);

            return (
              <div
                key={review.id}
                ref={index === 1 ? firstRevealedRef : undefined}
                tabIndex={index === 1 ? -1 : undefined}
                data-testid="review-history-entry"
                className="relative mb-3 last:mb-0"
              >
                {/* Timeline dot — colored by status */}
                <div
                  className={cn(
                    "absolute -left-[21px] top-1.5 size-2 rounded-full border-2 border-popover",
                    review.status === "completed"
                      ? "bg-status-success"
                      : review.status === "failed"
                        ? "bg-status-error"
                        : "bg-muted-foreground"
                  )}
                />

                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      Iteration {review.iteration}
                    </span>
                    {/* Node label badge (always gray for identification) */}
                    <Badge className={STATUS_TONE_CLASSES.neutral.badge}>
                      {nodeLabel}
                    </Badge>
                    {/* Decision badge (colored — only when meaningful) */}
                    {showDecision && (
                      <Badge className={cn(decisionBadgeClass(review.decision))}>
                        {review.decision}
                      </Badge>
                    )}
                    {!Number.isNaN(Date.parse(review.timestamp)) && (
                      <span className="text-xs text-muted-foreground">
                        {format(new Date(review.timestamp), "MMM d, HH:mm")}
                      </span>
                    )}
                  </div>

                  {/* Content preview */}
                  {content && (
                    <p className="line-clamp-3 break-words text-sm text-muted-foreground">
                      {content}
                    </p>
                  )}
                  {content && content.length > CONTENT_TRUNCATION_THRESHOLD && (
                    <Button
                      type="button"
                      variant="link"
                      size="xs"
                      onClick={() => setSelectedReview(review)}
                      className="h-auto px-0"
                    >
                      View full review
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
          {!showEarlier && earlier > 0 && (
            <Button
              type="button"
              variant="link"
              size="xs"
              className="h-auto px-0"
              data-testid="review-history-show-earlier"
              onClick={() => setShowEarlier(true)}
            >
              Show {earlier} earlier {earlier === 1 ? "review" : "reviews"}
            </Button>
          )}
        </div>
      )}

      <ReviewDetailDialog
        review={selectedReview}
        open={selectedReview !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedReview(null);
        }}
      />
    </div>
  );
}
