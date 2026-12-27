import { priorityMeta } from "@/lib/priorityMeta";
import { Pill } from "@/components/ui/Pill";

interface PriorityBadgeProps {
  /**
   * The priority to render. Typed loosely (`string | null | undefined`) rather
   * than `Priority` so display-only call sites (board cards, graph/timeline
   * nodes) can pass a possibly-stale/absent value straight from cached data:
   * an unknown or missing value renders nothing rather than crashing.
   */
  priority: string | null | undefined;
  /**
   * `"default"` (detail pages, list rows) vs `"compact"` (cramped board card
   * rows, graph/timeline markers) — same icon + label either way; only the
   * padding/text/icon size differ, mirroring `ReadinessBadge`/`StalledBadge`.
   */
  size?: "default" | "compact";
  /** The icon alone, for a cramped row; the label stays as the badge's accessible name. */
  iconOnly?: boolean;
  /** `null` drops the native `title`, for a badge inside an element whose own preview explains it. */
  title?: null;
  className?: string;
  "data-testid"?: string;
}

/**
 * Shared priority indicator (High/Medium/Low) — the single rendering of
 * `priorityMeta.ts`'s per-priority identity, reused everywhere an Epic/Story
 * priority appears (detail pages, list rows, board cards, graph/timeline
 * nodes). Unlike `ReadinessBadge`/`StalledBadge`, every valid priority renders
 * a visible chip (there is no "silence means fine" level — an item always has a
 * priority); but an *unknown* value (absent from stale cached data, or an older
 * API pod's payload) renders nothing, matching the null-tolerant `priorityMeta`
 * accessor.
 */
export default function PriorityBadge({
  priority,
  size = "default",
  iconOnly = false,
  title,
  className,
  "data-testid": dataTestId,
}: PriorityBadgeProps) {
  const meta = priorityMeta(priority);
  if (!meta) return null;

  return (
    <Pill
      tone={meta.tone}
      icon={meta.Icon}
      size={size}
      data-testid={dataTestId ?? `priority-badge-${priority}`}
      title={title === null ? undefined : `${meta.label} priority`}
      className={className}
    >
      {iconOnly ? <span className="sr-only">{meta.label}</span> : meta.label}
    </Pill>
  );
}
