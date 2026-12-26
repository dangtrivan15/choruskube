import { ListRow } from "@/components/ui/ListRow";
import { SectionHeading } from "@/components/ui/SectionHeading";
import { roadmapLevelMeta, type RoadmapLevel } from "@/lib/roadmapLevel";
import { cn } from "@/lib/utils";

export interface PanelShortcut {
  id: string;
  level: RoadmapLevel;
  title: string;
  context?: string;
  onSelect: () => void;
}

interface Props {
  /** The section's `h3`: "Blocked", "Stalled". */
  title: string;
  /** An empty list renders nothing. */
  items: PanelShortcut[];
  limit?: number;
  /** On the `<section>`; the overflow line is `${testid}-more`. */
  "data-testid": string;
  itemTestId: string;
}

/** Items a person can jump to from the item panel, one button each. */
export default function RoadmapPanelShortcuts({
  title,
  items,
  limit = 10,
  "data-testid": testId,
  itemTestId,
}: Props) {
  if (items.length === 0) return null;
  // A long roadmap lists only the first ten, newest wherever the caller orders them, and says how many more.
  const more = items.length - limit;
  return (
    <section data-testid={testId} className="space-y-1.5">
      <SectionHeading as="h3">{title}</SectionHeading>
      <ul className="space-y-1">
        {items.slice(0, limit).map((s) => {
          const meta = roadmapLevelMeta(s.level);
          return (
            <li key={s.id}>
              <ListRow
                render={<button type="button" />}
                data-testid={itemTestId}
                data-item-id={s.id}
                className="w-full justify-start gap-2 px-2.5 py-1.5 text-left text-sm"
                onClick={s.onSelect}
              >
                <meta.Icon aria-hidden className={cn("size-3.5 shrink-0", meta.textClass)} />
                <span className="min-w-0 flex-1 truncate">{s.title}</span>
                {s.context && (
                  <>
                    {" "}
                    <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">{s.context}</span>
                  </>
                )}
              </ListRow>
            </li>
          );
        })}
      </ul>
      {more > 0 && (
        <p data-testid={`${testId}-more`} className="px-2.5 text-xs text-muted-foreground">
          and {more} more
        </p>
      )}
    </section>
  );
}
