import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import PriorityBadge from "@/components/roadmap/PriorityBadge";
import { priorityMeta, PRIORITY_ORDER } from "@/lib/priorityMeta";
import { cn } from "@/lib/utils";
import type { Priority } from "@/lib/types";

interface PrioritySelectProps {
  value: Priority;
  onChange: (value: Priority) => void;
  /** Passed through to the trigger's `size` (matches the `select.tsx` primitive). */
  size?: "sm" | "default";
  /** Disable while a re-prioritize mutation is in flight. */
  disabled?: boolean;
  testId?: string;
  id?: string;
  /** `"badge"` shows the value as its `PriorityBadge`, so the control reads like the fact. */
  display?: "label" | "badge";
  /** The badge's test id when `display="badge"`. */
  badgeTestId?: string;
}

// The Root's `items` give the trigger the label; without them it shows the raw key.
const ITEMS = PRIORITY_ORDER.map((level) => ({ value: level, label: priorityMeta(level)!.label }));

/**
 * High/Medium/Low priority picker — reuses the shared `select.tsx` primitive
 * (Base UI). Used both in the create dialogs (setting the initial priority) and
 * inline on the Epic/Story detail pages (re-prioritizing via the PATCH
 * priority endpoint). Each option renders its `priorityMeta` icon + label so
 * the accent colour matches `PriorityBadge` everywhere the value is shown.
 */
export default function PrioritySelect({
  value,
  onChange,
  size = "default",
  disabled,
  testId,
  id,
  display = "label",
  badgeTestId,
}: PrioritySelectProps) {
  return (
    <Select
      value={value}
      items={ITEMS}
      onValueChange={(v) => {
        if (v) onChange(v as Priority);
      }}
      disabled={disabled}
    >
      <SelectTrigger
        id={id}
        data-testid={testId}
        aria-label="Priority"
        size={size}
        className="w-auto"
      >
        {display === "badge" ? (
          <SelectValue>
            <PriorityBadge priority={value} data-testid={badgeTestId} />
          </SelectValue>
        ) : (
          <SelectValue />
        )}
      </SelectTrigger>
      <SelectContent>
        {ITEMS.map(({ value: level, label }) => {
          const meta = priorityMeta(level)!;
          const Icon = meta.Icon;
          return (
            <SelectItem key={level} value={level} data-testid={`priority-option-${level}`}>
              <Icon aria-hidden="true" className={cn("size-3.5", meta.textClass)} />
              {label}
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}
