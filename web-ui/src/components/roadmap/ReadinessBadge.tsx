import { Lock } from "lucide-react";
import { Pill } from "@/components/ui/Pill";
import type { Readiness } from "@/lib/types";

interface ReadinessBadgeProps {
  readiness: Readiness | null;
  /**
   * `"default"` (the Roadmap Graph detail panel and the Story/Task list rows)
   * vs `"compact"` (the Epic board card's cramped Story row) — same icon,
   * text, and render-nothing-unless-BLOCKED contract either way; only the
   * padding/text/icon size differ so the badge doesn't overwhelm a tight
   * card row.
   */
  size?: "default" | "compact";
  /** `null` drops the native `title`, for a badge inside an element whose own preview explains it. */
  title?: null;
  "data-testid"?: string;
}

/**
 * Shared "Blocked" dependency-readiness indicator — the single
 * implementation behind all four call sites that render it (the Roadmap
 * Graph detail panel, the Epic board card's Story rows, and the Epic/Story
 * detail pages' Story/Task rows), so a future visual or copy change happens
 * in one place instead of drifting across four near-identical inline copies.
 *
 * Renders nothing at all for `null` or `"READY"` — matching the existing
 * "silence means fine" convention: a blocked item gets a visible callout, a
 * ready (or not-yet-computed) one gets no badge rather than a redundant
 * "Ready" pill.
 */
export default function ReadinessBadge({
  readiness,
  size = "default",
  title,
  "data-testid": dataTestId,
}: ReadinessBadgeProps) {
  if (readiness !== "BLOCKED") return null;

  return (
    <Pill
      tone="warning"
      dot
      icon={Lock}
      size={size}
      data-testid={dataTestId}
      title={title === null ? undefined : "Blocked by an unfinished dependency"}
    >
      Blocked
    </Pill>
  );
}
