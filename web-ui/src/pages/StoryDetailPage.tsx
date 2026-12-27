import { useId, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Trash2, Pencil, Plus } from "lucide-react";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import { ActionsMenu } from "@/components/ui/ActionsMenu";
import { MetaLine } from "@/components/ui/MetaLine";
import { Property, PropertyList } from "@/components/ui/PropertyList";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { ListRow } from "@/components/ui/ListRow";
import {
  useStory,
  useDeleteStory,
  useUpdateStoryPriority,
  useUpdateStoryTargetDate,
  useUpdateStoryStage,
} from "@/hooks/useStories";
import { useEpic } from "@/hooks/useEpics";
import { useTasks } from "@/hooks/useTasks";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import { Button } from "@/components/ui/button";
import EmptyState from "@/components/ui/EmptyState";
import { ListState, listStatus } from "@/components/ui/ListState";
import { Skeleton } from "@/components/ui/skeleton";
import MarkdownViewer from "@/components/ui/MarkdownViewer";
import TruncatedText from "@/components/ui/TruncatedText";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ApiError, apiErrorMessage } from "@/lib/api";
import { usePermission } from "@/hooks/usePermission";
import { usePageEnter } from "@/hooks/usePageEnter";
import { enterStyle } from "@/lib/motion";
import { readyToRollOut } from "@/lib/boardLanes";
import { priorityMeta } from "@/lib/priorityMeta";
import { storyRunFact, storyRunLive } from "@/lib/storyRuns";
import CreateTaskDialog from "@/components/roadmap/CreateTaskDialog";
import EditStoryDialog from "@/components/roadmap/EditStoryDialog";
import RoadmapBreadcrumb from "@/components/roadmap/RoadmapBreadcrumb";
import ReadinessBadge from "@/components/roadmap/ReadinessBadge";
import RoadmapReadyToggle from "@/components/roadmap/RoadmapReadyToggle";
import PriorityBadge from "@/components/roadmap/PriorityBadge";
import PrioritySelect from "@/components/roadmap/PrioritySelect";
import TargetDateField from "@/components/roadmap/TargetDateField";
import StageBadge from "@/components/roadmap/StageBadge";
import TaskStatusBadge from "@/components/roadmap/TaskStatusBadge";
import RollOutPrompt from "@/components/roadmap/RollOutPrompt";
import StoryRunControls from "@/components/roadmap/StoryRunControls";
import StoryRunAttention from "@/components/roadmap/StoryRunAttention";
import StoryRunLiveLink from "@/components/roadmap/StoryRunLiveLink";
import StorySpecPanel from "@/components/roadmap/StorySpecPanel";
import { SectionHeading } from "@/components/ui/SectionHeading";

/** Story detail — shows the Story itself plus the Task list underneath it. */
export default function StoryDetailPage() {
  const { epicId, storyId } = useParams<{ epicId: string; storyId: string }>();
  // Keyed by the route id, so nothing set on one Story is carried onto the next.
  return <StoryDetail key={storyId} epicId={epicId ?? ""} storyId={storyId ?? ""} />;
}

function StoryDetail({ epicId, storyId }: { epicId: string; storyId: string }) {
  const navigate = useNavigate();
  useRoadmapSubscription();
  const { canOperate, canAdmin } = usePermission();

  const { data: story, isLoading, isError, error, refetch } = useStory(storyId);
  // The Story's own Epic names the trail, not the route's.
  const { data: epic } = useEpic(story?.epicId);
  const updateStoryStage = useUpdateStoryStage();
  const { data: tasks, isLoading: tasksLoading, isError: tasksError, refetch: refetchTasks } = useTasks(storyId);
  const deleteStory = useDeleteStory(epicId);
  const updateStoryPriority = useUpdateStoryPriority();
  const updateStoryTargetDate = useUpdateStoryTargetDate();

  const [createTaskOpen, setCreateTaskOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [readyOnly, setReadyOnly] = useState(false);

  const priorityId = useId();
  const targetDateId = useId();
  const reasonId = useId();
  const pageEnter = usePageEnter(!isLoading);

  // "Ready to start" is the same predicate the server counts into `EpicResponse.readyItemCount`
  // (EpicReadinessAssembler#isStartable): still in backlog AND unblocked. Readiness alone would
  // keep finished Tasks in the list, since nothing upstream blocks work that is already done.
  const visibleTasks = readyOnly
    ? tasks?.filter((t) => t.status === "backlog" && t.readiness === "READY")
    : tasks;

  function handleDelete() {
    if (!storyId || !epicId) return;
    deleteStory.mutate(storyId, {
      onSuccess: () => {
        setDeleteOpen(false);
        navigate(`/roadmap/epics/${epicId}`);
      },
    });
  }

  // Roadmap alone until the Epic loads.
  const trail = epic ? (
    <RoadmapBreadcrumb variant="inline" root className="min-w-0" epic={{ id: epic.id, title: epic.title }} />
  ) : (
    <RoadmapBreadcrumb variant="inline" root className="min-w-0" />
  );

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

  if (!story && isError && !(error instanceof ApiError && error.status === 404)) {
    return (
      <PageShell spacing="relaxed" width="narrow" {...pageEnter}>
        <PageHeader title="Story" breadcrumb={trail} />
        <ListState
          status="error"
          error="Failed to load this Story."
          errorTestId="story-load-error"
          onRetry={() => refetch()}
        />
      </PageShell>
    );
  }

  if (!story) {
    return (
      <PageShell spacing="relaxed" width="narrow" {...pageEnter}>
        <PageHeader title="Story not found" data-testid="story-not-found" breadcrumb={trail} description="It may have been deleted." />
      </PageShell>
    );
  }

  const canEditOrDelete = canAdmin && story.progress.startedTasks === 0;

  return (
    <PageShell spacing="relaxed" width="narrow" {...pageEnter}>
      <PageHeader
        title={story.title}
        data-testid="story-detail-title"
        enterIndex={0}
        titleYields
        breadcrumb={trail}
        meta={
          <MetaLine data-testid="story-detail-meta">
            <StageBadge stage={story.stage} data-testid="story-detail-stage" />
            <span data-testid="story-detail-progress">
              {story.progress.doneTasks}/{story.progress.totalTasks} tasks done
            </span>
            <RelativeTime date={story.createdAt} prefix="created" />
            {storyRunLive(story) && <StoryRunLiveLink story={story} />}
          </MetaLine>
        }
      >
        <RollOutPrompt
          stage={story.stage}
          progress={story.progress}
          pending={updateStoryStage.isPending}
          onRollOut={() => updateStoryStage.mutate({ id: story.id, stage: "rolled_out" })}
          testId="story-detail-roll-out"
        />
        <StoryRunControls
          story={story}
          reasonId={reasonId}
          secondary={readyToRollOut(story.stage, story.progress)}
        />
        <ActionsMenu
          aria-label="Story actions"
          data-testid="story-actions-menu-trigger"
          items={
            canEditOrDelete
              ? [
                  {
                    label: "Edit…",
                    icon: Pencil,
                    onSelect: () => setEditOpen(true),
                    "data-testid": "story-edit-button",
                  },
                  {
                    label: "Delete…",
                    icon: Trash2,
                    destructive: true,
                    onSelect: () => setDeleteOpen(true),
                    "data-testid": "story-delete-button",
                  },
                ]
              : []
          }
        />
      </PageHeader>

      <StoryRunAttention story={story} reasonId={reasonId} className="motion-enter" style={enterStyle(1)} />

      <PropertyList data-testid="story-detail-properties" className="motion-enter" style={enterStyle(2)}>
        <Property label="Priority" htmlFor={canOperate ? priorityId : undefined}>
          {canOperate ? (
            <PrioritySelect
              id={priorityId}
              value={story.priority}
              size="sm"
              display="badge"
              badgeTestId="story-detail-priority-badge"
              disabled={updateStoryPriority.isPending}
              onChange={(p) => updateStoryPriority.mutate({ id: story.id, priority: p })}
              testId="story-detail-priority-select"
            />
          ) : (
            <PriorityBadge priority={story.priority} data-testid="story-detail-priority-badge" />
          )}
        </Property>
        <Property label="Target date" htmlFor={canOperate ? targetDateId : undefined}>
          {canOperate ? (
            <TargetDateField
              id={targetDateId}
              value={story.targetDate}
              disabled={updateStoryTargetDate.isPending}
              onChange={(targetDate) => updateStoryTargetDate.mutate({ id: story.id, targetDate })}
              testId="story-detail-target-date-input"
            />
          ) : (
            <TargetDateField value={story.targetDate} readOnly testId="story-detail-target-date" />
          )}
        </Property>
      </PropertyList>

      <section data-testid="story-detail-description" className="motion-enter" style={enterStyle(3)}>
        <SectionHeading as="h2" className="mb-2">Description</SectionHeading>
        <MarkdownViewer content={story.description} variant="body" headingLevel={3} />
      </section>

      <section className="motion-enter" style={enterStyle(4)}>
        <SectionHeading
          as="h2"
          variant="title"
          actions={
            <>
              <RoadmapReadyToggle checked={readyOnly} onChange={setReadyOnly} />
              {canOperate && (
                <Button data-testid="new-task-button" size="sm" onClick={() => setCreateTaskOpen(true)}>
                  <Plus className="size-4" />
                  New Task
                </Button>
              )}
            </>
          }
        >
          Tasks
        </SectionHeading>

        <div data-testid="task-list" className="mt-4">
          <ListState
            status={listStatus({ isLoading: tasksLoading, isError: tasksError, data: tasks }, tasks?.length === 0)}
            loading={Array.from({ length: 2 }).map((_, i) => (
              <Skeleton key={i} className="h-14 w-full mb-2" />
            ))}
            error="Failed to load tasks."
            onRetry={() => refetchTasks()}
            empty={{
              variant: "block",
              "data-testid": "task-list-empty",
              title: <>No tasks yet. Click &ldquo;New Task&rdquo; to create one.</>,
            }}
          >
            {visibleTasks?.length === 0 ? (
              <EmptyState
                data-testid="task-list-empty"
                title={<>No tasks are ready to start. Try turning off the &ldquo;Ready to start&rdquo; filter.</>}
              />
            ) : (
              visibleTasks?.map((task) => (
                <ListRow key={task.id} render={<Link to={`/tasks/${task.id}`} />} data-testid="task-item">
                  <div className="min-w-0 flex-1">
                    <TruncatedText as="div" className="font-medium text-sm">
                      {task.title}
                    </TruncatedText>
                    <MetaLine className="mt-1" data-testid="task-item-meta">
                      <TaskStatusBadge status={task.status} />
                      {task.storyRun && <span data-testid="task-run-state">{storyRunFact(task.storyRun)}</span>}
                      {priorityMeta(task.priority) && (
                        <PriorityBadge priority={task.priority} size="compact" data-testid="task-item-priority-badge" />
                      )}
                      {task.readiness === "BLOCKED" && (
                        <ReadinessBadge readiness={task.readiness} data-testid="task-item-readiness-badge" />
                      )}
                    </MetaLine>
                  </div>
                </ListRow>
              ))
            )}
          </ListState>
        </div>
      </section>

      <div className="motion-enter" style={enterStyle(5)}>
        <StorySpecPanel story={story} />
      </div>

      <CreateTaskDialog storyId={story.id} open={createTaskOpen} onOpenChange={setCreateTaskOpen} />

      <EditStoryDialog story={story} open={editOpen} onOpenChange={setEditOpen} />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={(open) => {
          setDeleteOpen(open);
          if (!open) deleteStory.reset();
        }}
        title="Delete Story"
        description={
          <>
            Are you sure you want to delete &ldquo;{story.title}&rdquo;? This action cannot be
            undone.
          </>
        }
        confirmLabel="Delete"
        pendingLabel="Deleting..."
        pending={deleteStory.isPending}
        error={deleteStory.isError ? apiErrorMessage(deleteStory.error, "Failed to delete.") : null}
        onConfirm={handleDelete}
        confirmTestId="delete-story-confirm"
      />
    </PageShell>
  );
}
