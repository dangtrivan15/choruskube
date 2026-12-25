import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { CheckCircle2, PackageCheck, Pencil, Trash2 } from "lucide-react";
import Authorized from "@/components/Authorized";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import { ActionsMenu, type ActionsMenuItem } from "@/components/ui/ActionsMenu";
import ErrorAlert from "@/components/ui/ErrorAlert";
import { ListState } from "@/components/ui/ListState";
import { MetaLine } from "@/components/ui/MetaLine";
import { Property, PropertyList } from "@/components/ui/PropertyList";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { isTerminalRunStatus } from "@/lib/runStatus";
import { shortRunId } from "@/lib/storyRuns";
import { useTask, useDeleteTask, useCompleteTask } from "@/hooks/useTasks";
import { useStory } from "@/hooks/useStories";
import { useEpic } from "@/hooks/useEpics";
import { useTaskRuns } from "@/hooks/useTaskRuns";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import { usePermission } from "@/hooks/usePermission";
import { usePageEnter } from "@/hooks/usePageEnter";
import { enterStyle } from "@/lib/motion";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import MarkdownViewer from "@/components/ui/MarkdownViewer";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ApiError, apiErrorMessage } from "@/lib/api";
import TaskRunHistoryList from "@/components/roadmap/TaskRunHistoryList";
import EditTaskDialog from "@/components/roadmap/EditTaskDialog";
import CloseTaskAsDeliveredDialog from "@/components/roadmap/CloseTaskAsDeliveredDialog";
import LevelBadge from "@/components/roadmap/LevelBadge";
import PriorityBadge from "@/components/roadmap/PriorityBadge";
import RoadmapBreadcrumb from "@/components/roadmap/RoadmapBreadcrumb";
import TaskStatusBadge from "@/components/roadmap/TaskStatusBadge";
import { SoftwareProjectFact } from "@/components/software-projects/SoftwareProjectFact";
import { SectionHeading } from "@/components/ui/SectionHeading";

/**
 * Task detail — the leaf of the hierarchy. Shows the Task itself and its full
 * run history. A Task runs with its Story, so a run starts from the Story.
 */
export default function TaskDetailPage() {
  const { id } = useParams<{ id: string }>();
  // Keyed by the route id, so nothing set on one Task is carried onto the next.
  return <TaskDetail key={id} id={id ?? ""} />;
}

function TaskDetail({ id }: { id: string }) {
  const navigate = useNavigate();
  useRoadmapSubscription();
  const { canOperate, canAdmin } = usePermission();

  const { data: task, isLoading, isError, error, refetch } = useTask(id);
  // The parent queries run before the early returns so hook order holds; each waits for its id.
  const { data: parentStory } = useStory(task?.storyId);
  const { data: parentEpic } = useEpic(parentStory?.epicId);
  const [runsPage, setRunsPage] = useState(0);
  const {
    data: runs,
    isLoading: runsLoading,
    isError: runsError,
    refetch: refetchRuns,
  } = useTaskRuns(id, { page: runsPage, size: 20 });
  const deleteTask = useDeleteTask(task?.storyId ?? "");
  const completeTask = useCompleteTask();

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [closeDeliveredOpen, setCloseDeliveredOpen] = useState(false);
  const pageEnter = usePageEnter(!isLoading);

  const storyHref = parentStory
    ? `/roadmap/epics/${parentStory.epicId}/stories/${parentStory.id}`
    : "/roadmap";

  function handleDelete() {
    if (!id) return;
    deleteTask.mutate(id, {
      onSuccess: () => {
        setDeleteOpen(false);
        navigate(storyHref);
      },
    });
  }

  function handleComplete() {
    if (!id) return;
    completeTask.mutate(id);
  }

  // Roadmap alone until both parents load.
  const trail =
    parentStory && parentEpic ? (
      <RoadmapBreadcrumb
        variant="inline"
        root
        className="min-w-0"
        story={{
          id: parentStory.id,
          title: parentStory.title,
          epicId: parentStory.epicId,
          epicTitle: parentEpic.title,
        }}
      />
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

  if (!task && isError && !(error instanceof ApiError && error.status === 404)) {
    return (
      <PageShell spacing="relaxed" width="narrow" {...pageEnter}>
        <PageHeader title="Task" breadcrumb={trail} />
        <ListState
          status="error"
          error="Failed to load this Task."
          errorTestId="task-load-error"
          onRetry={() => refetch()}
        />
      </PageShell>
    );
  }

  if (!task) {
    return (
      <PageShell spacing="relaxed" width="narrow" {...pageEnter}>
        <PageHeader title="Task not found" data-testid="task-not-found" breadcrumb={trail} />
        <p className="text-sm text-muted-foreground">It may have been deleted.</p>
      </PageShell>
    );
  }

  const canComplete = task.status === "in_progress" && task.latestRunStatus === "completed";

  const canCloseDelivered =
    task.storyRun == null &&
    (task.status === "backlog" ||
      (task.status === "in_progress" &&
        task.latestRunStatus != null &&
        isTerminalRunStatus(task.latestRunStatus)));

  const runsWithStory = task.status === "backlog" && task.storyRun == null;

  const actions: ActionsMenuItem[] = [
    ...(canOperate && canCloseDelivered
      ? [
          {
            label: "Close as delivered…",
            icon: PackageCheck,
            onSelect: () => setCloseDeliveredOpen(true),
            "data-testid": "task-close-delivered-button",
          },
        ]
      : []),
    ...(canAdmin && task.status === "backlog"
      ? [
          {
            label: "Edit…",
            icon: Pencil,
            onSelect: () => setEditOpen(true),
            "data-testid": "task-edit-button",
          },
          {
            label: "Delete…",
            icon: Trash2,
            destructive: true,
            onSelect: () => setDeleteOpen(true),
            "data-testid": "task-delete-button",
          },
        ]
      : []),
  ];

  return (
    <PageShell spacing="relaxed" width="narrow" {...pageEnter}>
      <PageHeader
        title={task.title}
        data-testid="task-detail-title"
        enterIndex={0}
        titleYields
        breadcrumb={trail}
        meta={
          <MetaLine data-testid="task-detail-meta">
            <LevelBadge level="task" />
            <span data-testid="task-detail-status">
              <TaskStatusBadge status={task.status} />
            </span>
            {task.storyRun && (
              <span data-testid="task-run-state">
                {task.storyRun.state} in{" "}
                <Link
                  to={`/runs/${task.storyRun.runId}`}
                  className="underline underline-offset-2 hover:no-underline"
                >
                  run {shortRunId(task.storyRun.runId)}
                </Link>
              </span>
            )}
            <RelativeTime date={task.createdAt} prefix="created" />
          </MetaLine>
        }
      >
        {canComplete && (
          <Authorized require="canOperate">
            <Button
              data-testid="task-complete-button"
              size="sm"
              disabled={completeTask.isPending}
              onClick={handleComplete}
            >
              <CheckCircle2 aria-hidden data-icon="inline-start" />
              {completeTask.isPending ? "Completing..." : "Complete"}
            </Button>
          </Authorized>
        )}
        <ActionsMenu aria-label="Task actions" data-testid="task-actions-menu-trigger" items={actions} />
      </PageHeader>

      {(runsWithStory || completeTask.isError) && (
        <div className="motion-enter space-y-2" style={enterStyle(1)}>
          {runsWithStory && (
            <p data-testid="task-runs-with-story" className="text-sm text-muted-foreground">
              {parentStory?.latestRun != null && !isTerminalRunStatus(parentStory.latestRun.status) ? (
                <>
                  This Task joins its <Link to={storyHref} className="underline">Story</Link>'s next run.
                </>
              ) : (
                <>
                  A Task runs with its Story. Start a run from the <Link to={storyHref} className="underline">Story</Link>.
                </>
              )}
            </p>
          )}
          {completeTask.isError && <ErrorAlert message="Failed to complete." />}
        </div>
      )}

      <PropertyList data-testid="task-detail-properties" className="motion-enter" style={enterStyle(2)}>
        <Property label="Priority">
          <PriorityBadge priority={task.priority} data-testid="task-detail-priority-badge" />
        </Property>
        <Property label="Project">
          <SoftwareProjectFact project={task.softwareProject} data-testid="task-software-project-chip" />
        </Property>
      </PropertyList>

      <section data-testid="task-detail-description" className="motion-enter" style={enterStyle(3)}>
        <SectionHeading as="h2" className="mb-2">Description</SectionHeading>
        <MarkdownViewer content={task.description} variant="body" headingLevel={3} />
      </section>

      <section className="motion-enter" style={enterStyle(4)}>
        <SectionHeading as="h2" variant="title">
          Run History
        </SectionHeading>
        <div className="mt-4">
          <TaskRunHistoryList
            runs={runs?.content}
            isLoading={runsLoading}
            isError={runsError}
            onRetry={() => refetchRuns()}
            page={runs}
            onPageChange={setRunsPage}
          />
        </div>
      </section>

      <EditTaskDialog task={task} open={editOpen} onOpenChange={setEditOpen} />
      <CloseTaskAsDeliveredDialog
        task={task}
        open={closeDeliveredOpen}
        onOpenChange={setCloseDeliveredOpen}
      />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={(open) => {
          setDeleteOpen(open);
          if (!open) deleteTask.reset();
        }}
        title="Delete Task"
        description={
          <>
            Are you sure you want to delete &ldquo;{task.title}&rdquo;? This action cannot be
            undone.
          </>
        }
        confirmLabel="Delete"
        pendingLabel="Deleting..."
        pending={deleteTask.isPending}
        error={deleteTask.isError ? apiErrorMessage(deleteTask.error, "Failed to delete.") : null}
        onConfirm={handleDelete}
        confirmTestId="delete-task-confirm"
      />
    </PageShell>
  );
}
