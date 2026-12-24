import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { X, Trash2, CheckCheck, Info, CheckCircle, AlertTriangle, XCircle } from "lucide-react";
import { useActivityFeed } from "@/hooks/useActivityFeed";
import { useMobileBreakpoint } from "@/hooks/useMobileBreakpoint";
import type { ActivityFeedEntry } from "@/lib/types";
import { formatDistanceToNow } from "date-fns";
import { STATUS_TONE_CLASSES } from "@/lib/statusColors";
import EmptyState from "@/components/ui/EmptyState";

interface ActivityFeedPanelProps {
  open: boolean;
  onClose: () => void;
}

const variantIcon: Record<ActivityFeedEntry["variant"], typeof Info> = {
  info: Info,
  success: CheckCircle,
  warning: AlertTriangle,
  error: XCircle,
};

export default function ActivityFeedPanel({ open, onClose }: ActivityFeedPanelProps) {
  const { entries, markAllRead, clearAll } = useActivityFeed();
  const panelRef = useRef<HTMLDivElement>(null);
  const isMobile = useMobileBreakpoint();

  // Mark all as read when panel opens
  useEffect(() => {
    if (open) {
      markAllRead();
    }
  }, [open, markAllRead]);

  // Close on Escape key
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [open, onClose]);

  // Close on click outside
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    // Delay to avoid closing immediately on the same click that opened it
    const timeout = setTimeout(() => {
      document.addEventListener("mousedown", handler);
    }, 0);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener("mousedown", handler);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Activity feed"
      className={
        isMobile
          ? "fixed inset-0 z-50 flex flex-col bg-popover"
          : "absolute right-2 top-[46px] z-50 flex h-[min(480px,calc(100dvh-4rem))] w-80 flex-col rounded-xl bg-popover text-popover-foreground shadow-overlay"
      }
    >
      {/* Header */}
      <div className="flex items-center justify-between px-4 pb-1 pt-3">
        <h2 className="text-sm font-semibold">Activity</h2>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => markAllRead()}
            aria-label="Mark all as read"
            title="Mark all as read"
            className="text-muted-foreground hover:text-foreground"
          >
            <CheckCheck className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={() => clearAll()}
            aria-label="Clear all"
            title="Clear all"
            className="text-muted-foreground hover:text-foreground"
          >
            <Trash2 className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onClose}
            aria-label="Close activity feed"
            className="text-muted-foreground hover:text-foreground"
          >
            <X className="size-4" />
          </Button>
        </div>
      </div>

      {/* Entries */}
      <div className="flex-1 overflow-y-auto">
        {entries.length === 0 ? (
          <EmptyState variant="compact" className="m-3" title="No activity yet" data-testid="activity-feed-empty" />
        ) : (
          <ul className="flex flex-col gap-0.5 px-2 pb-2" role="list">
            {entries.map((entry) => {
              const Icon = variantIcon[entry.variant];
              return (
                <li key={entry.id} className="flex gap-3 rounded-lg px-2 py-2.5">
                  <Icon className={`mt-0.5 size-4 shrink-0 ${STATUS_TONE_CLASSES[entry.variant].text}`} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm leading-snug">
                      {entry.actionUrl ? (
                        <Link to={entry.actionUrl} onClick={onClose} className="hover:underline">
                          {entry.message}
                        </Link>
                      ) : (
                        entry.message
                      )}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {formatDistanceToNow(entry.timestamp, { addSuffix: true })}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
