import { Link } from "react-router";
import { ChevronRight } from "lucide-react";
import TruncatedText from "@/components/ui/TruncatedText";
import { roadmapLevelMeta } from "@/lib/roadmapLevel";
import type { RunStorySummary, RunTaskSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { sectionHeadingVariants } from "@/components/ui/SectionHeading";

type BreadcrumbTask = Pick<
  RunTaskSummary,
  "id" | "title" | "epicId" | "epicTitle" | "storyId" | "storyTitle"
>;

type RoadmapBreadcrumbProps = {
  variant: "inline" | "stacked";
  className?: string;
  /** A first crumb (the project), inline only, with a chevron after it. */
  lead?: React.ReactNode;
  /** Inline only: `"level"` shows the leaf's level word ("Story") and keeps its title in the tooltip. */
  leaf?: "title" | "level";
  /** Inline only: a first "Roadmap" crumb linking to /roadmap. */
  root?: boolean;
} & (
  | { task: BreadcrumbTask; story?: never; epic?: never }
  | { story: RunStorySummary; task?: never; epic?: never }
  | { epic: { id: string; title: string }; task?: never; story?: never }
  | { task?: never; story?: never; epic?: never }
);

interface Segment {
  level: "epic" | "story" | "task";
  testId: string;
  href: string;
  title: string;
}

function buildStorySegments(story: RunStorySummary): Segment[] {
  return [
    {
      level: "epic",
      testId: "roadmap-breadcrumb-epic",
      href: `/roadmap/epics/${story.epicId}`,
      title: story.epicTitle,
    },
    {
      level: "story",
      testId: "roadmap-breadcrumb-story",
      href: `/roadmap/epics/${story.epicId}/stories/${story.id}`,
      title: story.title,
    },
  ];
}

function buildEpicSegments(epic: { id: string; title: string }): Segment[] {
  return [
    {
      level: "epic",
      testId: "roadmap-breadcrumb-epic",
      href: `/roadmap/epics/${epic.id}`,
      title: epic.title,
    },
  ];
}

function buildSegments(task: BreadcrumbTask): Segment[] {
  const segments: Segment[] = [];
  if (task.epicId) {
    segments.push({
      level: "epic",
      testId: "roadmap-breadcrumb-epic",
      href: `/roadmap/epics/${task.epicId}`,
      title: task.epicTitle ?? "",
    });
    if (task.storyId) {
      segments.push({
        level: "story",
        testId: "roadmap-breadcrumb-story",
        href: `/roadmap/epics/${task.epicId}/stories/${task.storyId}`,
        title: task.storyTitle ?? "",
      });
    }
  }
  segments.push({
    level: "task",
    testId: "roadmap-breadcrumb-task",
    href: `/tasks/${task.id}`,
    title: task.title,
  });
  return segments;
}

/**
 * Epic › Story › Task chain: inline in the run header, and stacked in the Run info
 * sheet, where the full chain wraps instead of truncating.
 * Given a Story instead (a run that has no Task) it ends at the Story, and given an Epic it
 * ends at the Epic.
 * Missing levels degrade gracefully: no story renders Epic › Task, no epic
 * renders Task alone.
 */
export default function RoadmapBreadcrumb({
  task,
  story,
  epic,
  variant,
  className,
  lead,
  leaf = "title",
  root = false,
}: RoadmapBreadcrumbProps) {
  const segments = story
    ? buildStorySegments(story)
    : task
      ? buildSegments(task)
      : epic
        ? buildEpicSegments(epic)
        : [];

  if (variant === "stacked") {
    return (
      <dl
        aria-label="Roadmap"
        data-testid="roadmap-breadcrumb"
        data-variant="stacked"
        className={cn("space-y-2", className)}
      >
        {segments.map((segment) => {
          const meta = roadmapLevelMeta(segment.level);
          return (
            // `dt`/`dd` must be direct children of this wrapper for the term/value pairing to hold.
            <div key={segment.level} className="min-w-0">
              <dt className={cn(sectionHeadingVariants(), "flex items-center gap-1.5")}>
                <meta.Icon className={cn("size-3.5 shrink-0", meta.textClass)} aria-hidden="true" />
                {meta.label}
              </dt>
              <dd className="mt-0.5">
                <Link
                  to={segment.href}
                  data-testid={segment.testId}
                  className="break-words font-medium text-primary hover:underline"
                >
                  {segment.title}
                </Link>
              </dd>
            </div>
          );
        })}
      </dl>
    );
  }

  return (
    <nav aria-label="Roadmap" data-testid="roadmap-breadcrumb" data-variant="inline" className={className}>
      <ol className="flex min-w-0 items-center gap-1">
        {root && (
          // Never shrinks, so a long trail truncates its titles, not the way back.
          <li className="flex shrink-0 items-center">
            <Link
              to="/roadmap"
              data-testid="roadmap-breadcrumb-roadmap"
              className="font-medium text-primary hover:underline"
            >
              Roadmap
            </Link>
          </li>
        )}
        {lead && (
          <li className="flex min-w-0 shrink-[0.5] items-center gap-1">
            {root && <ChevronRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />}
            {lead}
          </li>
        )}
        {segments.map((segment, idx) => {
          const meta = roadmapLevelMeta(segment.level);
          const isLeaf = idx === segments.length - 1;
          return (
            <li
              key={segment.level}
              className={cn(
                "flex items-center gap-1",
                // A non-leaf keeps a floor: beside a long leaf it would otherwise shrink to its icon.
                // A sole crumb takes the full shrink: shrink factors summing under 1 absorb only
                // that share of the overflow, so a long lone title would spill past its slot.
                isLeaf ? (idx === 0 ? "min-w-0 shrink" : "min-w-0 shrink-[0.25]") : "min-w-16 max-w-48 shrink",
              )}
            >
              {(idx > 0 || lead || root) && (
                <ChevronRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              )}
              <meta.Icon className={cn("size-3.5 shrink-0", meta.textClass)} aria-hidden="true" />
              <TruncatedText
                render={<Link to={segment.href} data-testid={segment.testId} />}
                tooltip={`${meta.label} · ${segment.title}`}
                className="min-w-0 font-medium text-primary hover:underline"
              >
                {isLeaf && leaf === "level" ? meta.label : segment.title}
              </TruncatedText>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
