import RoadmapPanelShortcuts, { type PanelShortcut } from "@/components/roadmap/RoadmapPanelShortcuts";
import { timelineAttention, type TimelineAttentionRef } from "@/lib/roadmapAttention";
import type { RoadmapTimelineResponse } from "@/lib/types";

interface Props {
  data: RoadmapTimelineResponse;
  onFocus: (epicId: string, storyId?: string) => void;
}

/** The timeline panel before anything is focused: what is blocked or stalled, each a way in. */
export default function RoadmapTimelinePanelEmpty({ data, onFocus }: Props) {
  const { blocked, stalled } = timelineAttention(data);
  const shortcuts = (refs: TimelineAttentionRef[]): PanelShortcut[] =>
    refs.map((r) => ({
      id: r.storyId ?? r.epicId,
      level: r.level,
      title: r.title,
      // An Epic's own entry sits nowhere but itself.
      ...(r.level === "story" ? { context: r.epicTitle } : {}),
      onSelect: () => (r.storyId ? onFocus(r.epicId, r.storyId) : onFocus(r.epicId)),
    }));

  return (
    <div data-testid="roadmap-timeline-panel-empty" className="space-y-5 text-sm">
      <h2 className="sr-only">Item details</h2>
      <p className="pr-9 text-muted-foreground">Select an Epic or Story to see its details.</p>
      {blocked.length === 0 && stalled.length === 0 && (
        <p data-testid="roadmap-timeline-panel-nothing" className="text-muted-foreground">
          Nothing on the roadmap is blocked or stalled.
        </p>
      )}
      <RoadmapPanelShortcuts
        title="Blocked"
        data-testid="roadmap-timeline-panel-blocked"
        itemTestId="roadmap-timeline-panel-empty-item"
        items={shortcuts(blocked)}
      />
      <RoadmapPanelShortcuts
        title="Stalled"
        data-testid="roadmap-timeline-panel-stalled"
        itemTestId="roadmap-timeline-panel-empty-item"
        items={shortcuts(stalled)}
      />
    </div>
  );
}
