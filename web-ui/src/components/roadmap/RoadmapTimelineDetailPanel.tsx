import { Link } from "react-router";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MetaLine } from "@/components/ui/MetaLine";
import { Property, PropertyList } from "@/components/ui/PropertyList";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { sectionHeadingVariants } from "@/components/ui/SectionHeading";
import ReadinessBadge from "@/components/roadmap/ReadinessBadge";
import StalledBadge from "@/components/roadmap/StalledBadge";
import StageBadge from "@/components/roadmap/StageBadge";
import PriorityBadge from "@/components/roadmap/PriorityBadge";
import MilestoneBadge from "@/components/roadmap/MilestoneBadge";
import BlockingChainSection from "@/components/roadmap/BlockingChainSection";
import RoadmapBreadcrumb from "@/components/roadmap/RoadmapBreadcrumb";
import RoadmapPanelShortcuts from "@/components/roadmap/RoadmapPanelShortcuts";
import { useBlockingChain } from "@/hooks/useBlockingChain";
import { priorityMeta } from "@/lib/priorityMeta";
import { roadmapLevelMeta } from "@/lib/roadmapLevel";
import { cn } from "@/lib/utils";
import type { TimelineEpicSummary, TimelineStorySummary } from "@/lib/types";

interface Props {
  epic: TimelineEpicSummary;
  /** Present only when the focused item is a Story nested under `epic`; absent when the focused
   * item is the Epic lane itself (the panel is keyed off the same URL focus that
   * drives everything else, and focus can point at either granularity). */
  story?: TimelineStorySummary;
  onClose(): void;
  /** Focuses a Story listed under an Epic. */
  onFocus?: (epicId: string, storyId?: string) => void;
}

function newestFirst(a: TimelineStorySummary, b: TimelineStorySummary): number {
  return a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? -1 : 1;
}

/**
 * Roadmap Timeline View's read-only detail panel — opened when a Story marker or Epic lane is
 * clicked (driven by the same URL focus the pan-to-center behavior already uses).
 * Deliberately a new, small component rather than reusing `RoadmapGraphDetailPanel`:
 * the Timeline's data model is Epic/Story-only (never Task), read-oriented (no dependency editing),
 * and every field but the blockers is already on screen — only the blocking chain, for a BLOCKED
 * Story, needs a fetch.
 */
export default function RoadmapTimelineDetailPanel({ epic, story, onClose, onFocus }: Props) {
  const item = story ?? epic;
  const meta = roadmapLevelMeta(story ? "story" : "epic");

  // Hooks must run unconditionally on every render — `enabled` is what actually gates the
  // network call, so this is harmlessly inert (query stays disabled) when nothing is focused as a
  // Story at all.
  const chainQuery = useBlockingChain("story", story?.id ?? "", story?.readiness === "BLOCKED");

  const blockedStories = epic.stories.filter((s) => s.readiness === "BLOCKED").sort(newestFirst);
  const stalledStories = epic.stories.filter((s) => s.stalled).sort(newestFirst);
  const storyShortcuts = (stories: TimelineStorySummary[]) =>
    stories.map((s) => ({
      id: s.id,
      level: "story" as const,
      title: s.title,
      onSelect: () => onFocus?.(epic.id, s.id),
    }));

  return (
    <div data-testid="roadmap-timeline-detail-panel" className="relative space-y-5">
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={onClose}
        data-testid="roadmap-timeline-detail-close"
        aria-label="Close detail panel"
        className="absolute right-0 top-0"
      >
        <X className="size-4" />
      </Button>

      <header className="space-y-2 pr-9">
        {story && (
          // The trail links to the Epic's own page; the header's Graph action already opens the Epic's graph.
          <div data-testid="roadmap-timeline-detail-parent">
            <RoadmapBreadcrumb variant="inline" epic={{ id: epic.id, title: epic.title }} className="min-w-0" />
          </div>
        )}
        <span
          data-testid="roadmap-timeline-detail-level"
          className={cn(sectionHeadingVariants(), "flex items-center gap-1.5")}
        >
          <meta.Icon aria-hidden className={cn("size-3.5 shrink-0", meta.textClass)} />
          {meta.label}
        </span>
        <h2
          data-testid="roadmap-timeline-detail-title"
          tabIndex={-1}
          className="text-base font-[650] leading-snug wrap-anywhere"
        >
          {item.title}
        </h2>
        <MetaLine data-testid="roadmap-timeline-detail-stage">
          <StageBadge stage={item.stage} />
          {story?.readiness === "BLOCKED" && (
            <ReadinessBadge readiness="BLOCKED" data-testid="roadmap-timeline-detail-readiness-badge" />
          )}
          {item.stalled && <StalledBadge stalled data-testid="roadmap-timeline-detail-stalled-badge" />}
          {!story && (
            <span data-testid="roadmap-timeline-detail-rollup">
              {epic.stories.length} {epic.stories.length === 1 ? "Story" : "Stories"}, {blockedStories.length} blocked,{" "}
              {stalledStories.length} stalled
            </span>
          )}
          {/* The timeline places a Story by when it was created, so its panel says when. */}
          <RelativeTime date={item.createdAt} prefix="created" />
        </MetaLine>
      </header>

      {(priorityMeta(item.priority) || (!story && epic.milestone)) && (
        <PropertyList data-testid="roadmap-timeline-detail-properties">
          {priorityMeta(item.priority) && (
            <Property label="Priority">
              <PriorityBadge priority={item.priority} data-testid="roadmap-timeline-detail-priority-badge" />
            </Property>
          )}
          {!story && epic.milestone && (
            <Property label="Milestone">
              <MilestoneBadge milestone={epic.milestone} className="max-w-full" data-testid="roadmap-timeline-detail-milestone" />
            </Property>
          )}
        </PropertyList>
      )}

      {story?.readiness === "BLOCKED" && (
        <BlockingChainSection
          chain={chainQuery.data}
          isLoading={chainQuery.isLoading}
          isError={chainQuery.isError}
          onRetry={() => chainQuery.refetch()}
        />
      )}

      {!story && (
        <RoadmapPanelShortcuts
          title="Blocked"
          data-testid="roadmap-timeline-detail-blocked"
          itemTestId="roadmap-timeline-detail-story-item"
          items={storyShortcuts(blockedStories)}
        />
      )}
      {!story && (
        <RoadmapPanelShortcuts
          title="Stalled"
          data-testid="roadmap-timeline-detail-stalled"
          itemTestId="roadmap-timeline-detail-story-item"
          items={storyShortcuts(stalledStories)}
        />
      )}

      <Link
        data-testid="roadmap-timeline-detail-open-link"
        to={story ? `/roadmap/epics/${epic.id}/stories/${story.id}` : `/roadmap/epics/${epic.id}`}
        className="inline-block text-sm text-primary hover:underline"
      >
        Open the {story ? "Story" : "Epic"}
      </Link>
    </div>
  );
}
