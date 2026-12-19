import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
  ArrowLeft,
  Trash2,
  Pencil,
  CheckCircle2,
  GitBranch,
  Layers,
  PackageCheck,
} from "lucide-react";
import Authorized from "@/components/Authorized";
import { isTerminalRunStatus } from "@/lib/runStatus";
import { useTask, useDeleteTask, useCompleteTask } from "@/hooks/useTasks";
import { useStory } from "@/hooks/useStories";
import { useTaskRuns } from "@/hooks/useTaskRuns";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import MarkdownViewer from "@/components/ui/MarkdownViewer";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import TaskRunHistoryList from "@/components/roadmap/TaskRunHistoryList";
import EditTaskDialog from "@/components/roadmap/EditTaskDialog";
import CloseTaskAsDeliveredDialog from "@/components/roadmap/CloseTaskAsDeliveredDialog";
import LevelBadge from "@/components/roadmap/LevelBadge";
import TaskStatusBadge from "@/components/roadmap/TaskStatusBadge";
import PageHeader from "@/components/layout/PageHeader";

/**
 * Task detail — the leaf of the hierarchy. Shows the Task itself and its full
 * run history. A Task runs with its Story, so a run starts from the Story.
 */
export default function TaskDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  useRoadmapSubscription();

  const { data: task, isLoading } = useTask(id);
  // Called unconditionally (before the isLoading/!task early return below) so hook order
  // stays stable across renders — `useStory` is itself `enabled: !!id`, so passing
  // `task?.storyId` (undefined while `task` hasn't loaded) is a safe no-op query rather than
  // a conditional hook call. Resolves the parent Story client-side since the
  // Task route/DTO carry `storyId` but not the `epicId` the Story route also needs.
  const { data: parentStory } = useStory(task?.storyId);
  const { data: runsPage, isLoading: runsLoading } = useTaskRuns(id);
  const deleteTask = useDeleteTask(task?.storyId ?? "");
  const completeTask = useCompleteTask();

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [closeDeliveredOpen, setCloseDeliveredOpen] = useState(false);

  function handleDelete() {
    if (!id) return;
    deleteTask.mutate(id, {
      onSuccess: () => {
        setDeleteOpen(false);
        navigate(-1);
      },
    });
  }

  function handleComplete() {
    if (!id) return;
    completeTask.mutate(id);
  }

  if (isLoading || !task) {
    return (
      <div className="p-6 space-y-4">
        <Skeleton className="h-6 w-1/3" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  const canComplete = task.status === "in_progress" && task.latestRunStatus === "completed";

  const canCloseDelivered =
    task.storyRun == null &&
    (task.status === "backlog" ||
      (task.status === "in_progress" &&
        task.latestRunStatus != null &&
        isTerminalRunStatus(task.latestRunStatus)));

  const sp = task.softwareProject;
  const Icon = sp.type === "repo_group" ? Layers : GitBranch;
  // Degrades to the roadmap root while the parent Story is resolving (or if it errored) —
  // normally already in the React Query cache from the drill-down path, so this
  // window is sub-second and the fallback is always a safe, valid destination.
  const backTo = parentStory
    ? `/roadmap/epics/${parentStory.epicId}/stories/${parentStory.id}`
    : "/roadmap";

  const closeDeliveredButton = canCloseDelivered && (
    <Button
      data-testid="task-close-delivered-button"
      variant="outline"
      size="sm"
      onClick={() => setCloseDeliveredOpen(true)}
    >
      <PackageCheck className="size-4" />
      Close as delivered
    </Button>
  );

  return (
    <div className="min-w-0 space-y-6 p-4 md:p-6 max-w-3xl">
      <Link
        to={backTo}
        className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        Back to Story
      </Link>

      <div className="flex min-w-0 items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-2">
          <LevelBadge level="task" />
          <h2 data-testid="task-detail-title" className="text-xl font-semibold break-words">
            {task.title}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <span data-testid="task-detail-status">
              <TaskStatusBadge status={task.status} storyRun={task.storyRun} linkRun />
            </span>
            <span
              data-testid="task-software-project-chip"
              className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-1 text-xs font-medium"
            >
              <Icon className="size-3.5 shrink-0" />
              {sp.name}
            </span>
          </div>
        </div>
      </div>

      <div data-testid="task-detail-description">
        <h3 className="text-sm font-medium text-muted-foreground mb-2">Description</h3>
        <MarkdownViewer content={task.description} maxHeight="max-h-72" />
      </div>

      {task.status === "backlog" && task.storyRun == null && (
        <p data-testid="task-runs-with-story" className="text-sm text-muted-foreground">
          {parentStory?.latestRun != null && !isTerminalRunStatus(parentStory.latestRun.status) ? (
            <>
              This Task joins its <Link to={backTo} className="underline">Story</Link>'s next run.
            </>
          ) : (
            <>
              A Task runs with its Story. Start a run from the <Link to={backTo} className="underline">Story</Link>.
            </>
          )}
        </p>
      )}

      <div className="flex flex-wrap gap-2 pt-2 border-t">
        {task.status === "backlog" && (
          <>
            <Authorized require="canOperate">
              {closeDeliveredButton}
            </Authorized>
            <Authorized require="canAdmin">
              <Button
                data-testid="task-edit-button"
                variant="ghost"
                size="sm"
                onClick={() => setEditOpen(true)}
              >
                <Pencil className="size-4" />
                Edit
              </Button>
              <Button
                data-testid="task-delete-button"
                variant="ghost"
                size="sm"
                onClick={() => setDeleteOpen(true)}
              >
                <Trash2 className="size-4" />
                Delete
              </Button>
            </Authorized>
          </>
        )}
        {task.status === "in_progress" && (
          <Authorized require="canOperate">
            <Button
              data-testid="task-complete-button"
              size="sm"
              onClick={handleComplete}
              disabled={!canComplete || completeTask.isPending}
            >
              <CheckCircle2 className="size-4" />
              {completeTask.isPending ? "Completing..." : "Complete"}
            </Button>
            {closeDeliveredButton}
          </Authorized>
        )}
      </div>
      {completeTask.isError && (
        <p className="text-sm text-destructive">Failed to complete.</p>
      )}

      <div className="pt-4 border-t">
        <PageHeader title="Run History" />
        <div className="mt-4">
          <TaskRunHistoryList runs={runsPage?.content} isLoading={runsLoading} />
        </div>
      </div>

      <EditTaskDialog task={task} open={editOpen} onOpenChange={setEditOpen} />
      <CloseTaskAsDeliveredDialog
        task={task}
        open={closeDeliveredOpen}
        onOpenChange={setCloseDeliveredOpen}
      />

      <Dialog
        open={deleteOpen}
        onOpenChange={(open) => {
          setDeleteOpen(open);
          if (!open) deleteTask.reset();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Task</DialogTitle>
            <DialogDescription>
              Are you sure you want to delete &ldquo;{task.title}&rdquo;? This action cannot be
              undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            {deleteTask.isError && (
              <p className="text-sm text-destructive mr-auto">Failed to delete.</p>
            )}
            <Button variant="ghost" onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button
              data-testid="delete-task-confirm"
              variant="destructive"
              onClick={handleDelete}
              disabled={deleteTask.isPending}
            >
              {deleteTask.isPending ? "Deleting..." : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
