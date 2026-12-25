import { useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import RunRow from "@/components/runs/RunRow";
import StartRunDialog from "@/components/runs/StartRunDialog";
import Authorized from "@/components/Authorized";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import { listStatus } from "@/components/ui/ListState";
import { PagedList } from "@/components/ui/PagedList";
import SortDropdown from "@/components/ui/SortDropdown";
import { usePageEnter } from "@/hooks/usePageEnter";
import { useRuns } from "@/hooks/useRuns";
import { enterStyle } from "@/lib/motion";
import type { SortParam } from "@/lib/types";

// Also the Select's `items`, which give its trigger the label; without them it shows the raw value.
const STATUS_OPTIONS = [
  { value: "all", label: "All statuses" },
  { value: "running", label: "Running" },
  { value: "awaiting_human", label: "Awaiting Human" },
  { value: "awaiting_retry", label: "Awaiting Retry" },
  { value: "completed", label: "Completed" },
  { value: "failed", label: "Failed" },
  { value: "blocked", label: "Blocked" },
] as const;

const RUN_SORT_OPTIONS = [
  { label: "Started (newest first)", field: "startedAt", direction: "desc" as const },
  { label: "Started (oldest first)", field: "startedAt", direction: "asc" as const },
  { label: "Name A-Z", field: "name", direction: "asc" as const },
  { label: "Name Z-A", field: "name", direction: "desc" as const },
  { label: "Status A-Z", field: "status", direction: "asc" as const },
  { label: "Status Z-A", field: "status", direction: "desc" as const },
];

export default function RunListPage() {
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [sort, setSort] = useState<SortParam | null>(null);
  const [page, setPage] = useState(0);

  const activeStatus = statusFilter === "all" ? undefined : statusFilter;
  const { data: pageData, isLoading, isError, error, refetch } = useRuns(activeStatus, undefined, {
    page,
    size: 20,
    sort,
  });
  const runs = pageData?.content;
  const status = listStatus({ isLoading, isError, data: pageData }, runs?.length === 0);
  const pageEnter = usePageEnter(status !== "loading");

  return (
    <PageShell fill {...pageEnter}>
      <PageHeader
        title="Runs"
        data-testid="run-list-heading"
        enterIndex={0}
        toolbar={
          <>
            <Select
              value={statusFilter}
              items={STATUS_OPTIONS}
              onValueChange={(v) => {
                setStatusFilter(v ?? "all");
                setPage(0);
              }}
            >
              <SelectTrigger data-testid="run-list-status-filter" aria-label="Filter by status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUS_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="ml-auto">
              <SortDropdown
                options={RUN_SORT_OPTIONS}
                currentSort={sort}
                onSort={(s) => {
                  setSort(s);
                  setPage(0);
                }}
              />
            </div>
          </>
        }
      >
        <Authorized require="canOperate">
          <StartRunDialog />
        </Authorized>
      </PageHeader>

      <PagedList
        data-testid="run-list-table"
        status={status}
        error={`Failed to load runs: ${error?.message ?? "Unknown error"}`}
        onRetry={() => refetch()}
        empty={{ title: "No runs found.", "data-testid": "run-list-empty" }}
        page={pageData}
        onPageChange={setPage}
      >
        {runs?.map((run, i) => (
          <RunRow key={run.id} run={run} className="motion-enter" style={enterStyle(1 + i)} />
        ))}
      </PagedList>
    </PageShell>
  );
}
