import { priorityMeta, PRIORITY_ORDER } from "@/lib/priorityMeta";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import type { Priority } from "@/lib/types";

interface PriorityFilterProps {
  /** The active priority filter, or `undefined` for "All" (no filtering). */
  value: Priority | undefined;
  onChange: (value: Priority | undefined) => void;
}

const OPTIONS = [
  { value: "all", label: "All", "data-testid": "priority-filter-all" },
  ...PRIORITY_ORDER.map((level) => ({
    value: level,
    label: priorityMeta(level)!.label,
    "data-testid": `priority-filter-${level}`,
  })),
] as const;

/**
 * Roadmap toolbar "priority" filter — an All / High / Medium / Low segmented
 * control. Selecting a level filters the Epic list to that priority (threaded
 * into `useEpics`' `?priority=` query param); "All" clears the filter
 * (`undefined`).
 */
export default function PriorityFilter({ value, onChange }: PriorityFilterProps) {
  return (
    <SegmentedControl
      data-testid="priority-filter"
      aria-label="Filter by priority"
      value={value ?? "all"}
      onValueChange={(next) => onChange(next === "all" ? undefined : next)}
      options={OPTIONS}
    />
  );
}
