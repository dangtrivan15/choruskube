import { useState } from "react";
import { Link } from "react-router";
import { useAllStories } from "@/hooks/useStories";
import { usePageEnter } from "@/hooks/usePageEnter";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import { enterStyle } from "@/lib/motion";
import { priorityMeta } from "@/lib/priorityMeta";
import type { PaginationParams } from "@/lib/types";
import { ListRow } from "@/components/ui/ListRow";
import { listStatus } from "@/components/ui/ListState";
import { MetaLine } from "@/components/ui/MetaLine";
import { PagedList } from "@/components/ui/PagedList";
import { RelativeTime } from "@/components/ui/RelativeTime";
import TruncatedText from "@/components/ui/TruncatedText";
import PriorityBadge from "@/components/roadmap/PriorityBadge";
import ReadinessBadge from "@/components/roadmap/ReadinessBadge";
import StageBadge from "@/components/roadmap/StageBadge";
import RoadmapViewControls from "@/components/roadmap/RoadmapViewControls";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";

const PAGE_SIZE = 20;

/**
 * Story list — every Story in the org, the Story-level counterpart of `RoadmapPage`'s Epic list
 * and the flat reading of the same items the Story Board arranges by stage. Backed by the same
 * org-wide `GET /stories` listing the board already uses, so this page adds a view, not an
 * endpoint.
 *
 * There is no "Ready to start" filter here, unlike the Epic list: `useAllStories` has no readiness
 * parameter, and readiness is computed per Epic (`EpicService`'s per-Epic Story listing), so this
 * listing has nothing to filter on. `ReadinessBadge` is still rendered for the same reason
 * `StoryBoardCard` renders it — one row shape for Stories wherever they appear, and it stays
 * silent until the listing carries a value.
 */
export default function StoryListPage() {
  const [page, setPage] = useState(0);
  const pagination: PaginationParams = { page, size: PAGE_SIZE };
  const { data: pageData, isLoading, isError, refetch } = useAllStories(undefined, pagination);
  const stories = pageData?.content;
  const status = listStatus({ isLoading, isError, data: pageData }, stories?.length === 0);
  useRoadmapSubscription();
  const pageEnter = usePageEnter(status !== "loading");

  return (
    <PageShell fill {...pageEnter}>
      <PageHeader title="Roadmap" data-testid="story-list-heading" enterIndex={0}>
        <RoadmapViewControls level="story" view="list" />
      </PageHeader>

      <PagedList
        data-testid="story-list"
        status={status}
        error="Failed to load stories."
        onRetry={() => refetch()}
        empty={{ title: "No stories yet. Open an Epic to create one.", "data-testid": "story-list-empty" }}
        page={pageData}
        onPageChange={setPage}
      >
        {stories?.map((story, i) => (
          <ListRow
            key={story.id}
            data-testid="story-item"
            className="motion-enter"
            style={enterStyle(1 + i)}
          >
            <Link
              to={`/roadmap/epics/${story.epicId}/stories/${story.id}`}
              className="min-w-0 flex-1"
            >
              <TruncatedText as="div" className="font-medium text-sm">
                {story.title}
              </TruncatedText>
              <MetaLine className="mt-1" data-testid="story-item-meta">
                <StageBadge stage={story.stage} data-testid="story-item-stage" />
                {priorityMeta(story.priority) && (
                  <PriorityBadge
                    priority={story.priority}
                    size="compact"
                    data-testid="story-item-priority-badge"
                  />
                )}
                {story.readiness === "BLOCKED" && (
                  <ReadinessBadge readiness={story.readiness} data-testid="story-item-readiness-badge" />
                )}
                <span data-testid="story-item-progress">
                  {story.progress.doneTasks}/{story.progress.totalTasks} tasks done
                </span>
                <RelativeTime date={story.createdAt} />
              </MetaLine>
            </Link>
          </ListRow>
        ))}
      </PagedList>
    </PageShell>
  );
}
