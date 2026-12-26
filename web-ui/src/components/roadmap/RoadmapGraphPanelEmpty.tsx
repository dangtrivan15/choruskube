import RoadmapPanelShortcuts from "@/components/roadmap/RoadmapPanelShortcuts";
import { blockedRoots } from "@/lib/roadmapAttention";
import type { RoadmapGraphSnapshot } from "@/lib/types";

interface Props {
  snapshot: Pick<RoadmapGraphSnapshot, "stories" | "tasks">;
  onSelect: (id: string) => void;
}

/** The graph panel before anything is selected: what is blocked, each a way in. */
export default function RoadmapGraphPanelEmpty({ snapshot, onSelect }: Props) {
  const blocked = blockedRoots(snapshot);
  return (
    <div data-testid="roadmap-graph-panel-empty" className="space-y-5 text-sm">
      <h2 className="sr-only">Item details</h2>
      <p className="pr-9 text-muted-foreground">
        Select an item in the graph to see what blocks it and change its dependencies.
      </p>
      {blocked.length === 0 ? (
        <p data-testid="roadmap-graph-panel-nothing-blocked" className="text-muted-foreground">
          Nothing in this Epic is blocked.
        </p>
      ) : (
        <RoadmapPanelShortcuts
          title="Blocked"
          data-testid="roadmap-graph-panel-blocked"
          itemTestId="roadmap-graph-panel-empty-item"
          items={blocked.map((b) => ({
            id: b.id,
            level: b.itemType,
            title: b.title,
            onSelect: () => onSelect(b.id),
          }))}
        />
      )}
    </div>
  );
}
