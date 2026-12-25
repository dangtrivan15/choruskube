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

/** The meta line already says every Task is done; this is the move. */
export default function RollOutPrompt({ stage, progress, pending, onRollOut, testId }: RollOutPromptProps) {
  if (!readyToRollOut(stage, progress)) return null;

  return (
    <Authorized require="canOperate">
      <Button
        data-testid={`${testId ?? "roll-out-prompt"}-button`}
        size="sm"
        disabled={pending}
        onClick={onRollOut}
      >
        <Rocket aria-hidden data-icon="inline-start" />
        Roll out
      </Button>
    </Authorized>
  );
}
