import StatusCallout from "@/components/ui/StatusCallout";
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
          </li>
        ))}
      </ul>
    </StatusCallout>
  );
}
