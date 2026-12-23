import { Rocket } from "lucide-react";
import Authorized from "@/components/Authorized";
import { Button } from "@/components/ui/button";
import { readyToRollOut } from "@/lib/boardLanes";
import type { EpicStage, WorkItemProgress } from "@/lib/types";

interface RollOutPromptProps {
  stage: EpicStage;
  progress: WorkItemProgress;
  pending?: boolean;
  onRollOut: () => void;
  testId?: string;
}

/**
 * Prompts the deliberate "this shipped" move, and nothing more.
 *
 * Stage is human-owned by design — `rolled_out` means shipped, which a Task rollup cannot know
 * (every Task can be code-complete with the change still undeployed). So this is a prompt rather
 * than an automation: it surfaces exactly when the counts say the work is finished and the stage
 * still says it is not, and it asks. Renders nothing otherwise.
 */
export default function RollOutPrompt({ stage, progress, pending, onRollOut, testId }: RollOutPromptProps) {
  if (!readyToRollOut(stage, progress)) return null;

  return (
    <Authorized require="canOperate">
      <div className="flex flex-wrap items-center gap-2" data-testid={testId ?? "roll-out-prompt"}>
        <span className="text-sm text-muted-foreground">
          All {progress.totalTasks} {progress.totalTasks === 1 ? "task is" : "tasks are"} done — not yet rolled out.
        </span>
        <Button
          data-testid={`${testId ?? "roll-out-prompt"}-button`}
          size="sm"
          disabled={pending}
          onClick={onRollOut}
        >
          <Rocket className="size-4" />
          Roll out
        </Button>
      </div>
    </Authorized>
  );
}
