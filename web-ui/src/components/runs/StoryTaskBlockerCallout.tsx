import StatusCallout from "@/components/ui/StatusCallout";
import type { StoryTaskBlocker } from "@/lib/types";

/** Warns before the click that the approval ends the run `blocked`; the server computed `blockers`. */
export default function StoryTaskBlockerCallout({
  blockers,
}: {
  blockers: StoryTaskBlocker[] | null | undefined;
}) {
  if (!blockers || blockers.length === 0) return null;
  return (
    <StatusCallout
      tone="warning"
      title="This approval ends the run blocked; the left-out Tasks are still deleted"
      data-testid="gate-story-task-blockers"
    >
      <ul className="mt-1 space-y-1">
        {blockers.map((b) => (
          <li
            key={`${b.taskId ?? "story"}:${b.blockingType}:${b.blockingId}`}
            data-testid="gate-story-task-blocker"
          >
            {b.taskId == null ? "This Story" : (b.title ?? b.taskId)} waits on {b.blockingType}{" "}
            {b.blockingTitle ?? b.blockingId}
          </li>
        ))}
      </ul>
      <p className="mt-1 text-muted-foreground">
        Dependencies you add by editing the breakdown are not counted.
      </p>
    </StatusCallout>
  );
}
