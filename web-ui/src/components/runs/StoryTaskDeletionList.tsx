import StatusCallout from "@/components/ui/StatusCallout";
import { describeWaiter } from "@/lib/storyTaskWaits";
import type { StoryTaskDeletion } from "@/lib/types";

/** The Tasks approving a Story run's plan deletes, shown before the click: the deletion cannot be undone. */
export default function StoryTaskDeletionList({
  deletions,
}: {
  deletions: StoryTaskDeletion[] | null | undefined;
}) {
  if (!deletions || deletions.length === 0) return null;
  return (
    <StatusCallout tone="warning" title="Approving deletes these Tasks" data-testid="gate-story-task-deletions">
      <ul className="mt-1 space-y-1">
        {deletions.map((d) => (
          <li key={d.taskId} data-testid="gate-story-task-deletion" data-task-id={d.taskId}>
            <span className="font-medium">{d.title}</span>{" "}
            <span className="text-muted-foreground">{d.reason}</span>
            {d.waiting && d.waiting.length > 0 && (
              <div className="mt-0.5 pl-3" data-testid="gate-story-task-waiters">
                <span className="text-muted-foreground">Waiting on it, and no longer once it is deleted:</span>
                <ul className="list-disc pl-5">
                  {d.waiting.map((w) => (
                    <li key={w.dependencyId} data-testid="gate-story-task-waiter" data-item-id={w.id}>
                      {describeWaiter(w)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </li>
        ))}
      </ul>
    </StatusCallout>
  );
}
