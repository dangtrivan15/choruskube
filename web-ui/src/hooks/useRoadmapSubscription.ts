import { useQueryClient } from "@tanstack/react-query";
import type { RoadmapItemEvent } from "@/lib/types";
import { showEventToast } from "@/lib/toast-messages";
import { useActivityFeed } from "./useActivityFeed";
import { useStompSubscription } from "./useStompSubscription";
import { useResolveFeedTopic } from "@/FeedTopicContext";

export function useRoadmapSubscription() {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();
  const resolveFeedTopic = useResolveFeedTopic();

  // refetchOnWindowFocus is off app-wide, so after a reconnect gap this is the only refresh an
  // expanded board column gets.
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["epics"] });
    queryClient.invalidateQueries({ queryKey: ["stories"] });
    queryClient.invalidateQueries({ queryKey: ["tasks"] });
    // Epic-changed events carry an assignment change; a Milestone's epicCount rollup can shift
    // on the same event (the "Group Epics under a named Milestone /
    // Release" feature). No milestone-typed event exists yet ("milestone_changed" is reserved,
    // unused), so this invalidation rides every roadmap-items event rather than filtering on
    // itemType.
    queryClient.invalidateQueries({ queryKey: ["milestones"] });
  };

  useStompSubscription(resolveFeedTopic("roadmap-items"), (message) => {
    refresh();

    try {
      const event: RoadmapItemEvent = JSON.parse(message.body);
      const entry = showEventToast(event);
      if (entry) addEntry(entry);
    } catch {
      // Ignore parse errors — still invalidated the query
    }
  }, refresh);
}
