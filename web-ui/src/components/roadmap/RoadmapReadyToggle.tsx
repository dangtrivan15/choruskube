import { CircleCheck } from "lucide-react";
import { ToggleChip } from "@/components/ui/SegmentedControl";

interface RoadmapReadyToggleProps {
  checked: boolean;
  onChange: (v: boolean) => void;
}

/**
 * Shared "Ready to start" filter toggle for the four roadmap views (Roadmap
 * list, Roadmap board, Epic detail, Story detail).
 */
export default function RoadmapReadyToggle({ checked, onChange }: RoadmapReadyToggleProps) {
  return (
    <ToggleChip
      data-testid="ready-to-start-toggle"
      aria-label="Ready to start"
      pressed={checked}
      onPressedChange={onChange}
      icon={CircleCheck}
    >
      Ready to start
    </ToggleChip>
  );
}
