import { Link } from "react-router";
import { Badge } from "@/components/ui/badge";
import { storyRunNote, storyRunNoteParts } from "@/lib/storyRuns";
import type { TaskStoryRunRef } from "@/lib/types";

interface Props {
  status: string;
  storyRun?: TaskStoryRunRef | null;
  linkRun?: boolean;
}

function statusBadge(status: string) {
  switch (status) {
    case "backlog":
      return <Badge variant="outline">backlog</Badge>;
    case "in_progress":
      return <Badge variant="secondary">in progress</Badge>;
    case "done":
      return <Badge variant="default">done</Badge>;
    default:
      return <Badge variant="outline">{status}</Badge>;
  }
}

/**
 * Not StageBadge: a Task has no board stage, and its terminal state is "done", not "rolled out".
 * A Task's own status, plus the state it holds in a live story run when it is in one. */
export default function TaskStatusBadge({ status, storyRun, linkRun }: Props) {
  const note = storyRun ? storyRunNoteParts(storyRun) : null;
  return (
    <>
      {statusBadge(status)}
      {storyRun && note && (
        <span data-testid="task-run-state" className="text-xs text-muted-foreground">
          {linkRun ? (
            <>
              {note.lead}{" "}
              <Link to={`/runs/${storyRun.runId}`} className="underline hover:no-underline">
                {note.run}
              </Link>
            </>
          ) : (
            storyRunNote(storyRun)
          )}
        </span>
      )}
    </>
  );
}
