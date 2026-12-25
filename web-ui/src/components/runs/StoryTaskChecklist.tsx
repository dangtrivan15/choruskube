import { useState } from "react";
import { Link } from "react-router";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ListState, listStatus } from "@/components/ui/ListState";
import { Skeleton } from "@/components/ui/skeleton";
import TruncatedText from "@/components/ui/TruncatedText";
import { useRunStoryTasks } from "@/hooks/useStoryRuns";
import { STATUS_TONE_CLASSES } from "@/lib/statusColors";
import { mergedCount, storyTaskStateTone } from "@/lib/storyRuns";

/** The Story's Tasks as this run sees them: each one's state and the branches it built. */
export default function StoryTaskChecklist({ runId }: { runId: string }) {
  const { data, isLoading, isError, refetch } = useRunStoryTasks(runId, true);

  // A query with neither data nor an error (disabled or paused) must show the skeleton:
  // listStatus alone would call it ready and render an empty checklist.
  const status = listStatus(
    { isLoading: isLoading || (!data && !isError), isError, data },
    data?.length === 0,
  );

  return (
    <ListState
      status={status}
      loading={
        <div data-testid="story-task-checklist-loading" className="space-y-2">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      }
      error="Failed to load the Story's Tasks."
      errorTestId="story-task-checklist-error"
      onRetry={() => refetch()}
      empty={{
        variant: "inline",
        "data-testid": "story-task-checklist-empty",
        title: "The run's Tasks are fixed when the plan is approved.",
      }}
    >
      <ul data-testid="story-task-checklist" className="space-y-2">
        {data?.map((task) => (
          <Card
            render={<li />}
            key={task.taskId}
            data-testid="story-task-row"
            data-task-id={task.taskId}
            data-state={task.state}
            className="min-w-0 space-y-1 px-2.5 py-1.5 text-sm"
          >
            <div className="flex min-w-0 items-center gap-2">
              <TruncatedText
                render={<Link to={`/tasks/${task.taskId}`} />}
                className="min-w-0 flex-1 font-medium text-primary hover:underline"
              >
                {task.title}
              </TruncatedText>
              <Badge variant="outline" className={STATUS_TONE_CLASSES[storyTaskStateTone(task.state)].badge}>
                {task.state}
              </Badge>
            </div>
            {task.branches.map((b) => (
              <p
                key={`${b.repo}:${b.branch}`}
                data-testid="story-task-branch"
                className="break-all font-mono text-xs text-muted-foreground"
              >
                {b.repo}: {b.branch} @ {b.sha.slice(0, 7)}
              </p>
            ))}
            {task.note && <p className="text-xs text-muted-foreground">{task.note}</p>}
          </Card>
        ))}
      </ul>
    </ListState>
  );
}

/** Progress at a glance; opens the full checklist. */
export function StoryTaskProgressChip({ runId }: { runId: string }) {
  const [open, setOpen] = useState(false);
  const { data } = useRunStoryTasks(runId, true);

  const label = !data
    ? "Tasks"
    : data.length === 0
      ? "Tasks: set at plan approval"
      : `Tasks ${mergedCount(data).merged} of ${data.length} merged`;

  return (
    <>
      <Button
        type="button"
        variant="link"
        size="xs"
        className="h-auto px-0"
        data-testid="run-summary-story-tasks"
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="3xl">
          <DialogHeader>
            <DialogTitle>Story Tasks</DialogTitle>
            <DialogDescription>Each Task this run builds, and where its branches stand</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-auto">
            <StoryTaskChecklist runId={runId} />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
