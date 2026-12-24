import { roadmapLevelMeta, type RoadmapLevel } from "@/lib/roadmapLevel";
import { Pill } from "@/components/ui/Pill";

interface Props {
  level: RoadmapLevel;
  size?: "default" | "compact";
  className?: string;
}

/**
 * "Kind" eyebrow chip — level icon + label ("Epic"/"Story"/"Task") in the
 * level's accent color. The single rendering of `roadmapLevel.ts`'s per-level
 * identity, reused on all three detail pages and their board
 * cards so Epic/Story/Task read as distinct and consistent everywhere they
 * appear. Chip form factor matches the existing `epic-software-project-chip`
 * styling (EpicDetailPage.tsx).
 */
export default function LevelBadge({ level, size = "default", className }: Props) {
  const meta = roadmapLevelMeta(level);
  return (
    <Pill tone={meta.tone} icon={meta.Icon} size={size} data-testid={`level-badge-${level}`} className={className}>
      {meta.label}
    </Pill>
  );
}
