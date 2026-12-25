import { useId, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { Pencil, Trash2, Plus } from "lucide-react";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import { ActionsMenu } from "@/components/ui/ActionsMenu";
import { MetaLine } from "@/components/ui/MetaLine";
import { Property, PropertyList } from "@/components/ui/PropertyList";
import { ListRow } from "@/components/ui/ListRow";
import {
  useEpic,
  useDeleteEpic,
  useUpdateEpicPriority,
  useUpdateEpicTargetDate,
  useUpdateEpicStage,
} from "@/hooks/useEpics";
import { useAssignEpicMilestone } from "@/hooks/useMilestones";
import { useStories } from "@/hooks/useStories";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import type { SortParam, Priority } from "@/lib/types";
import { priorityMeta } from "@/lib/priorityMeta";
import { Button } from "@/components/ui/button";
import EmptyState from "@/components/ui/EmptyState";
import { ListState, listStatus } from "@/components/ui/ListState";
import { Skeleton } from "@/components/ui/skeleton";
import MarkdownViewer from "@/components/ui/MarkdownViewer";
import TruncatedText from "@/components/ui/TruncatedText";
import SortDropdown from "@/components/ui/SortDropdown";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ApiError, apiErrorMessage } from "@/lib/api";
import { usePermission } from "@/hooks/usePermission";
import { usePageEnter } from "@/hooks/usePageEnter";
import { enterStyle } from "@/lib/motion";
import EditEpicDialog from "@/components/roadmap/EditEpicDialog";
import CreateStoryDialog from "@/components/roadmap/CreateStoryDialog";
import ReadinessBadge from "@/components/roadmap/ReadinessBadge";
import RoadmapReadyToggle from "@/components/roadmap/RoadmapReadyToggle";
import PriorityBadge from "@/components/roadmap/PriorityBadge";
import PrioritySelect from "@/components/roadmap/PrioritySelect";
import PriorityFilter from "@/components/roadmap/PriorityFilter";
import RoadmapBreadcrumb from "@/components/roadmap/RoadmapBreadcrumb";
import { SoftwareProjectFact } from "@/components/software-projects/SoftwareProjectFact";
import MilestoneBadge from "@/components/roadmap/MilestoneBadge";
import MilestoneSelect from "@/components/roadmap/MilestoneSelect";
import TargetDateField from "@/components/roadmap/TargetDateField";
import LevelBadge from "@/components/roadmap/LevelBadge";
import StageBadge from "@/components/roadmap/StageBadge";
import RollOutPrompt from "@/components/roadmap/RollOutPrompt";
import EpicDependenciesSection from "@/components/roadmap/EpicDependenciesSection";
import { SectionHeading } from "@/components/ui/SectionHeading";

// Client-side Story sort options for the embedded list (the Story list here is
// fetched whole via useStories, not paginated) — priority only, ranked by
// priorityMeta's `order`. Mirrors RoadmapPage's server-side priority sort, but
// applied in-memory since there is no list endpoint call to attach `?sort=` to.
const STORY_SORT_OPTIONS = [
  { label: "Priority (High→Low)", field: "priority", direction: "desc" as const },
  { label: "Priority (Low→High)", field: "priority", direction: "asc" as const },
];

/** Epic detail — shows the Epic itself plus the Story list underneath it. */
export default function EpicDetailPage() {
  const { epicId } = useParams<{ epicId: string }>();
  // Keyed by the route id, so nothing set on one Epic is carried onto the next.
  return <EpicDetail key={epicId} epicId={epicId ?? ""} />;
}

function EpicDetail({ epicId }: { epicId: string }) {
  const navigate = useNavigate();
  useRoadmapSubscription();
  const { canOperate, canAdmin } = usePermission();

  const { data: epic, isLoading, isError, error, refetch } = useEpic(epicId);
  // `false`: this page has no "ready to start" filter, so the hook's optimistic write targets the
  // unfiltered board cache. The detail view itself refreshes off the hook's ["epics"] invalidation.
  const updateEpicStage = useUpdateEpicStage(false);
  const {
    data: stories,
    isLoading: storiesLoading,
    isError: storiesError,
    refetch: refetchStories,
  } = useStories(epicId);
  const deleteEpic = useDeleteEpic();
  const updateEpicPriority = useUpdateEpicPriority();
  const updateEpicTargetDate = useUpdateEpicTargetDate();
  const assignMilestone = useAssignEpicMilestone();

  const [editOpen, setEditOpen] = useState(false);
  const [createStoryOpen, setCreateStoryOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [readyOnly, setReadyOnly] = useState(false);
  const [priorityFilter, setPriorityFilter] = useState<Priority | undefined>(undefined);
  const [storySort, setStorySort] = useState<SortParam | null>(null);

  const priorityId = useId();
  const targetDateId = useId();
  const milestoneId = useId();
  const pageEnter = usePageEnter(!isLoading);

  // Client-side filter + sort over the whole embedded Story list — mirrors the
  // existing `readyOnly` filter above, chained with the priority filter, then
  // the priority sort (by priorityMeta's `order`).
  const visibleStories = (() => {
    let list = stories;
    if (!list) return list;
    // `readyTaskCount`, not `readiness === "READY"`: readiness describes the Story's dependencies,
    // so a Story whose Tasks have all shipped is still READY and would survive this filter. The
    // count is the same predicate the server applies to `readyItemCount`, so the filter and the
    // Epic's ready count agree on what "ready to start" means.
    if (readyOnly) list = list.filter((s) => (s.readyTaskCount ?? 0) > 0);
    if (priorityFilter) list = list.filter((s) => s.priority === priorityFilter);
    if (storySort?.field === "priority") {
      const dir = storySort.direction;
      list = [...list].sort((a, b) => {
        const oa = priorityMeta(a.priority)?.order ?? 0;
        const ob = priorityMeta(b.priority)?.order ?? 0;
        return dir === "desc" ? ob - oa : oa - ob;
      });
    }
    return list;
  })();

  function handleDelete() {
    if (!epicId) return;
    deleteEpic.mutate(epicId, {
      onSuccess: () => {
        setDeleteOpen(false);
        navigate("/roadmap");
      },
    });
  }

  const trail = <RoadmapBreadcrumb variant="inline" root className="min-w-0" />;

  if (isLoading) {
    return (
      <PageShell spacing="relaxed" width="narrow" {...pageEnter}>
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-6 w-2/3" />
        <Skeleton className="h-3 w-1/2" />
        <Skeleton className="h-24 w-full" />
      </PageShell>
    );
  }

  if (!epic && isError && !(error instanceof ApiError && error.status === 404)) {
    return (
      <PageShell spacing="relaxed" width="narrow" {...pageEnter}>
        <PageHeader title="Epic" breadcrumb={trail} />
        <ListState
          status="error"
          error="Failed to load this Epic."
          errorTestId="epic-load-error"
          onRetry={() => refetch()}
        />
      </PageShell>
    );
  }

  if (!epic) {
    return (
      <PageShell spacing="relaxed" width="narrow" {...pageEnter}>
        <PageHeader title="Epic not found" data-testid="epic-not-found" breadcrumb={trail} />
        <p className="text-sm text-muted-foreground">It may have been deleted.</p>
      </PageShell>
    );
  }

  const repos = epic.repos ?? [];
  const canEditOrDelete = canAdmin && epic.progress.startedTasks === 0;
  const filteredEmptyTitle =
    readyOnly && priorityFilter ? (
      <>
        No stories match the current filters. Try turning off the &ldquo;Ready to start&rdquo; filter or clearing the
        priority filter.
      </>
    ) : priorityFilter ? (
      <>No stories match the selected priority. Try clearing the priority filter.</>
    ) : (
      <>No stories are ready to start. Try turning off the &ldquo;Ready to start&rdquo; filter.</>
    );

  return (
    <PageShell spacing="relaxed" width="narrow" {...pageEnter}>
      <PageHeader
        title={epic.title}
        data-testid="epic-detail-title"
        enterIndex={0}
        titleYields
        breadcrumb={trail}
        meta={
          <MetaLine data-testid="epic-detail-meta">
            <LevelBadge level="epic" />
            <StageBadge stage={epic.stage} data-testid="epic-detail-stage" />
            <span data-testid="epic-detail-progress">
              {epic.progress.doneTasks}/{epic.progress.totalTasks} tasks done
            </span>
            <RelativeTime date={epic.createdAt} prefix="created" />
          </MetaLine>
        }
      >
        <RollOutPrompt
          stage={epic.stage}
          progress={epic.progress}
          pending={updateEpicStage.isPending}
          onRollOut={() => updateEpicStage.mutate({ id: epic.id, stage: "rolled_out" })}
          testId="epic-detail-roll-out"
        />
        <ActionsMenu
          aria-label="Epic actions"
          data-testid="epic-actions-menu-trigger"
          items={
            canEditOrDelete
              ? [
                  {
                    label: "Edit…",
                    icon: Pencil,
                    onSelect: () => setEditOpen(true),
                    "data-testid": "epic-edit-button",
                  },
                  {
                    label: "Delete…",
                    icon: Trash2,
                    destructive: true,
                    onSelect: () => setDeleteOpen(true),
                    "data-testid": "epic-delete-button",
                  },
                ]
              : []
          }
        />
      </PageHeader>

      <PropertyList data-testid="epic-detail-properties" className="motion-enter" style={enterStyle(1)}>
        <Property label="Priority" htmlFor={canOperate ? priorityId : undefined}>
          {canOperate ? (
            <PrioritySelect
              id={priorityId}
              value={epic.priority}
              size="sm"
              display="badge"
              badgeTestId="epic-detail-priority-badge"
              disabled={updateEpicPriority.isPending}
              onChange={(p) => updateEpicPriority.mutate({ id: epic.id, priority: p })}
              testId="epic-detail-priority-select"
            />
          ) : (
            <PriorityBadge priority={epic.priority} data-testid="epic-detail-priority-badge" />
          )}
        </Property>
        <Property label="Target date" htmlFor={canOperate ? targetDateId : undefined}>
          {canOperate ? (
            <TargetDateField
              id={targetDateId}
              value={epic.targetDate}
              disabled={updateEpicTargetDate.isPending}
              onChange={(targetDate) => updateEpicTargetDate.mutate({ id: epic.id, targetDate })}
              testId="epic-detail-target-date-input"
            />
          ) : (
            <TargetDateField value={epic.targetDate} readOnly testId="epic-detail-target-date" />
          )}
        </Property>
        <Property label="Milestone" htmlFor={canOperate ? milestoneId : undefined}>
          {canOperate ? (
            <MilestoneSelect
              id={milestoneId}
              value={epic.milestone?.id ?? null}
              softwareProjectId={epic.softwareProject.id}
              size="sm"
              display="badge"
              badgeTestId="epic-detail-milestone-badge"
              assigned={epic.milestone}
              disabled={assignMilestone.isPending}
              onChange={(id) => assignMilestone.mutate({ id: epic.id, milestoneId: id })}
              testId="epic-detail-milestone-select"
            />
          ) : epic.milestone ? (
            <MilestoneBadge milestone={epic.milestone} data-testid="epic-detail-milestone-badge" />
          ) : (
            <span className="text-muted-foreground">None</span>
          )}
        </Property>
        <Property label="Project" data-testid="epic-software-project">
          <SoftwareProjectFact project={epic.softwareProject} data-testid="epic-software-project-chip" />
        </Property>
        {repos.length > 0 && (
          <Property label="Repositories">
            <MetaLine>
              {repos.map((r) => (
                <a
                  key={r.id}
                  data-testid="epic-repo-pill"
                  href={r.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={r.name}
                  className="block max-w-full truncate text-primary hover:underline"
                >
                  {r.name}
                </a>
              ))}
            </MetaLine>
          </Property>
        )}
      </PropertyList>

      <section data-testid="epic-detail-description" className="motion-enter" style={enterStyle(2)}>
        <SectionHeading as="h2" className="mb-2">Description</SectionHeading>
        <MarkdownViewer content={epic.description} variant="body" headingLevel={3} />
      </section>

      {epic.motivation && (
        <section className="motion-enter" style={enterStyle(3)}>
          <SectionHeading as="h2" className="mb-2">Motivation</SectionHeading>
          <MarkdownViewer content={epic.motivation} variant="body" headingLevel={3} />
        </section>
      )}

      <section className="motion-enter" style={enterStyle(4)}>
        <SectionHeading
          as="h2"
          variant="title"
          actions={
            <>
              <RoadmapReadyToggle checked={readyOnly} onChange={setReadyOnly} />
              <PriorityFilter value={priorityFilter} onChange={setPriorityFilter} />
              <SortDropdown options={STORY_SORT_OPTIONS} currentSort={storySort} onSort={setStorySort} />
              {canOperate && (
                <Button data-testid="new-story-button" size="sm" onClick={() => setCreateStoryOpen(true)}>
                  <Plus className="size-4" />
                  New Story
                </Button>
              )}
            </>
          }
        >
          Stories
        </SectionHeading>

        <div data-testid="story-list" className="mt-4">
          <ListState
            status={listStatus({ isLoading: storiesLoading, isError: storiesError, data: stories }, stories?.length === 0)}
            loading={Array.from({ length: 2 }).map((_, i) => (
              <Skeleton key={i} className="h-14 w-full mb-2" />
            ))}
            error="Failed to load stories."
            onRetry={() => refetchStories()}
            empty={{
              variant: "block",
              "data-testid": "story-list-empty",
              title: <>No stories yet. Click &ldquo;New Story&rdquo; to create one.</>,
            }}
          >
            {visibleStories?.length === 0 ? (
              <EmptyState data-testid="story-list-empty" title={filteredEmptyTitle} />
            ) : (
              visibleStories?.map((story) => (
                <ListRow
                  key={story.id}
                  render={<Link to={`/roadmap/epics/${epic.id}/stories/${story.id}`} />}
                  data-testid="story-item"
                >
                  <div className="min-w-0 flex-1">
                    <TruncatedText as="div" className="font-medium text-sm">
                      {story.title}
                    </TruncatedText>
                    <MetaLine className="mt-1" data-testid="story-item-meta">
                      <StageBadge stage={story.stage} data-testid="story-item-stage" />
                      {priorityMeta(story.priority) && (
                        <PriorityBadge priority={story.priority} size="compact" data-testid="story-item-priority-badge" />
                      )}
                      {story.readiness === "BLOCKED" && (
                        <ReadinessBadge readiness={story.readiness} data-testid="story-item-readiness-badge" />
                      )}
                      <span data-testid="story-item-progress">
                        {story.progress.doneTasks}/{story.progress.totalTasks} tasks done
                      </span>
                    </MetaLine>
                  </div>
                </ListRow>
              ))
            )}
          </ListState>
        </div>
      </section>

      {/* A div, not a section: the dependencies component is its own section with its own heading. */}
      <div className="motion-enter" style={enterStyle(5)}>
        <EpicDependenciesSection epicId={epic.id} />
      </div>

      <EditEpicDialog epic={editOpen ? epic : null} open={editOpen} onOpenChange={setEditOpen} />
      <CreateStoryDialog epicId={epic.id} open={createStoryOpen} onOpenChange={setCreateStoryOpen} />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={(open) => {
          setDeleteOpen(open);
          if (!open) deleteEpic.reset();
        }}
        title="Delete Epic"
        description={
          <>
            Are you sure you want to delete &ldquo;{epic.title}&rdquo;? This action cannot be
            undone.
          </>
        }
        confirmLabel="Delete"
        pendingLabel="Deleting..."
        pending={deleteEpic.isPending}
        error={deleteEpic.isError ? apiErrorMessage(deleteEpic.error, "Failed to delete.") : null}
        onConfirm={handleDelete}
        confirmTestId="delete-epic-confirm"
      />
    </PageShell>
  );
}
