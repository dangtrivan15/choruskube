import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import MilestoneBadge from "@/components/roadmap/MilestoneBadge";
import { useMilestones } from "@/hooks/useMilestones";
import type { MilestoneRef } from "@/lib/types";

/** Sentinel value for the "None" option — Base UI `Select` items need a non-empty string value,
 * so `null` (unassigned) is represented as this string and translated back to `null` in
 * `onChange`. Never collides with a real Milestone id (a UUID). */
const NONE_VALUE = "__none__";

interface MilestoneSelectProps {
  /** The currently assigned Milestone id, or `null` for unassigned. */
  value: string | null;
  onChange: (milestoneId: string | null) => void;
  /** Scopes the option list to Milestones belonging to this software project (a
   * Milestone and its Epics must share a project). */
  softwareProjectId: string | undefined;
  size?: "sm" | "default";
  disabled?: boolean;
  testId?: string;
  id?: string;
  /** `"badge"` shows the assigned Milestone as its `MilestoneBadge`, so the control reads like the fact. */
  display?: "label" | "badge";
  /** The badge's test id when `display="badge"`. */
  badgeTestId?: string;
  /** The assigned Milestone as the item reports it, shown until the project's list loads. */
  assigned?: MilestoneRef | null;
}

/**
 * Project-scoped Milestone picker, including a "None" option to clear the assignment — the
 * Milestone equivalent of `PrioritySelect`/`SoftwareProjectSelect`. Used on the create/edit-Epic
 * dialogs and the inline Epic detail page selector.
 */
export default function MilestoneSelect({
  value,
  onChange,
  softwareProjectId,
  size = "default",
  disabled,
  testId,
  id,
  display = "label",
  badgeTestId,
  assigned,
}: MilestoneSelectProps) {
  const { data } = useMilestones(softwareProjectId);
  const milestones = data?.content ?? [];
  // Shown until the list loads, or the trigger would read "None" for an assigned Milestone.
  const selected =
    milestones.find((m) => m.id === value) ?? (assigned && assigned.id === value ? assigned : undefined);

  return (
    <Select
      value={value ?? NONE_VALUE}
      onValueChange={(v) => onChange(v && v !== NONE_VALUE ? v : null)}
      disabled={disabled || !softwareProjectId}
    >
      <SelectTrigger
        id={id}
        data-testid={testId ?? "milestone-select"}
        aria-label="Milestone"
        size={size}
        className={display === "badge" ? "w-auto max-w-full" : "w-full"}
      >
        {display === "badge" ? (
          <SelectValue placeholder="None">
            {selected ? (
              <MilestoneBadge milestone={selected} data-testid={badgeTestId} />
            ) : (
              <span className="text-muted-foreground">None</span>
            )}
          </SelectValue>
        ) : (
          <SelectValue placeholder="None">{selected ? selected.name : "None"}</SelectValue>
        )}
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE_VALUE} data-testid="milestone-option-none">
          None
        </SelectItem>
        {milestones.map((m) => (
          <SelectItem key={m.id} value={m.id} data-testid={`milestone-option-${m.id}`}>
            {m.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
