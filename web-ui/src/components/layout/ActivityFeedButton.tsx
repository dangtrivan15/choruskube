import { Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useActivityFeed } from "@/hooks/useActivityFeed";

interface ActivityFeedButtonProps {
  onClick: () => void;
}

export default function ActivityFeedButton({ onClick }: ActivityFeedButtonProps) {
  const { unreadCount } = useActivityFeed();

  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={onClick}
      className="relative text-muted-foreground hover:text-foreground"
      aria-label={
        unreadCount > 0
          ? `Activity feed — ${unreadCount} unread`
          : "Activity feed"
      }
    >
      <Bell className="size-4" />
      {unreadCount > 0 && (
        <span
          data-testid="activity-feed-unread-count"
          className="absolute -right-0.5 -top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full border border-status-error/40 bg-tint-status-error px-1 text-[10px] font-bold text-foreground"
        >
          {unreadCount > 99 ? "99+" : unreadCount}
        </span>
      )}
    </Button>
  );
}
