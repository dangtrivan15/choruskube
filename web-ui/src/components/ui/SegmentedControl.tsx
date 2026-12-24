import type * as React from "react";
import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export const segmentedTrackClass =
  "inline-flex h-8 max-w-full shrink-0 items-center gap-0.5 overflow-x-auto rounded-lg bg-wash p-1 text-sm";

// Pressed and active states swap colour instantly (`pressable-toggle`): a keyboard action must not animate.
export function segmentVariants({ active }: { active: boolean }): string {
  return cn(
    "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2.5 font-medium select-none pressable-toggle [&_svg]:size-4",
    active
      ? "bg-primary text-primary-foreground"
      : "text-muted-foreground hover:text-foreground",
  );
}

export function toggleChipVariants({ pressed }: { pressed: boolean }): string {
  return cn(
    "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium select-none pressable-toggle disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-4",
    pressed
      ? "bg-primary text-primary-foreground not-disabled:hover:bg-primary-hover"
      : "bg-wash text-muted-foreground not-disabled:hover:bg-wash-strong not-disabled:hover:text-foreground",
  );
}

export interface SegmentedControlOption<V extends string> {
  value: V;
  label: React.ReactNode;
  title?: string;
  className?: string;
  "data-testid"?: string;
}

export interface SegmentedControlProps<V extends string> {
  "aria-label": string;
  value: V | undefined;
  onValueChange: (value: V) => void;
  options: readonly SegmentedControlOption<V>[];
  className?: string;
  "data-testid"?: string;
}

/** A single-choice track of buttons. Re-clicking the pressed one is ignored, so it never empties. */
export function SegmentedControl<V extends string>({
  "aria-label": ariaLabel,
  value,
  onValueChange,
  options,
  className,
  "data-testid": testId,
}: SegmentedControlProps<V>) {
  return (
    <ToggleGroup<V>
      aria-label={ariaLabel}
      data-testid={testId}
      value={value === undefined ? [] : [value]}
      onValueChange={(next) => {
        if (next.length === 1) onValueChange(next[0]);
      }}
      className={cn(segmentedTrackClass, className)}
    >
      {options.map((option) => (
        <Toggle
          key={option.value}
          value={option.value}
          title={option.title}
          data-testid={option["data-testid"]}
          className={cn(segmentVariants({ active: value === option.value }), option.className)}
        >
          {option.label}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}

export interface ToggleChipProps {
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
  disabled?: boolean;
  icon?: LucideIcon;
  "aria-label"?: string;
  "data-testid"?: string;
  children: React.ReactNode;
}

export function ToggleChip({
  pressed,
  onPressedChange,
  disabled,
  icon: Icon,
  "aria-label": ariaLabel,
  "data-testid": testId,
  children,
}: ToggleChipProps) {
  return (
    <Toggle
      pressed={pressed}
      onPressedChange={onPressedChange}
      disabled={disabled}
      aria-label={ariaLabel}
      data-testid={testId}
      className={toggleChipVariants({ pressed })}
    >
      {Icon && <Icon />}
      {children}
    </Toggle>
  );
}
