import type { MilestoneProgress } from "@/lib/types";
import { milestoneProgressSegments } from "@/lib/milestoneProgress";

interface MilestoneProgressBarProps {
  progress: MilestoneProgress;
  "data-testid"?: string;
}

/**
 * Done and in-progress segments over a Milestone's descendant-Task track, in the status tokens
 * the rest of the roadmap uses (`status-success`, `status-info`). With no Tasks it is an empty track.
 */
export default function MilestoneProgressBar({
  progress,
  "data-testid": dataTestId,
}: MilestoneProgressBarProps) {
  const segments = milestoneProgressSegments(progress);
  return (
    <div
      data-testid={dataTestId}
      title={`${progress.doneTasks}/${progress.totalTasks} tasks done`}
      className="flex h-2 w-full min-w-16 overflow-hidden rounded-full bg-tint-status-neutral"
    >
      {/* Not started is the track, so a Milestone with nothing started reads empty, not full. The count
          beside the bar carries the number. */}
      <div className="h-full bg-status-success" style={{ width: `${segments.done}%` }} />
      <div className="h-full bg-status-info" style={{ width: `${segments.inProgress}%` }} />
    </div>
  );
}
