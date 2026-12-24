import { useEffect, useRef } from "react";
import { format } from "date-fns";
import { useNodeLogs } from "@/hooks/useRuns";
import { InlineLoading, ListState, listStatus } from "@/components/ui/ListState";
import { Card } from "@/components/ui/card";
import { logLevelStyle } from "@/lib/logLevelStyles";
import { cn } from "@/lib/utils";

interface ExecutionLogsProps {
  runId: string;
  nodeExecId: string;
  isActive: boolean;
}

export default function ExecutionLogs({
  runId,
  nodeExecId,
  isActive,
}: ExecutionLogsProps) {
  const logsQuery = useNodeLogs(runId, nodeExecId, isActive);
  const { data: logs, refetch } = logsQuery;
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [logs]);

  const status = listStatus(logsQuery, !logs || logs.length === 0);
  if (!logs || status !== "ready") {
    return (
      <ListState
        status={status === "ready" ? "empty" : status}
        loading={<InlineLoading label="Loading logs..." className="justify-center" />}
        error="Failed to load logs."
        onRetry={() => refetch()}
        empty={{ variant: "inline", className: "py-4 text-center", title: "No logs available." }}
      />
    );
  }

  return (
    <Card
      ref={scrollRef}
      data-testid="execution-logs"
      className="max-h-80 overflow-y-auto p-3 font-mono text-xs"
    >
      {logs.map((log) => {
        const { Icon, icon, label, border, row } = logLevelStyle(log.level);
        return (
          <div
            key={log.id}
            data-testid="log-row"
            data-level={log.level}
            className={cn("flex items-start gap-2 border-l-2 py-0.5 pl-2", border, row)}
          >
            <span className="shrink-0 text-muted-foreground">
              {format(new Date(log.timestamp), "HH:mm:ss.SSS")}
            </span>
            <Icon aria-hidden className={cn("mt-px h-3.5 w-3.5 shrink-0", icon)} />
            <span
              data-testid="log-level"
              className={cn("shrink-0 w-12 text-right uppercase", label)}
            >
              {log.level}
            </span>
            <span className="break-all">{log.message}</span>
          </div>
        );
      })}
    </Card>
  );
}
