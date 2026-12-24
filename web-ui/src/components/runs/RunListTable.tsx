import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { formatDistanceToNow } from "date-fns";
import { useRuns } from "@/hooks/useRuns";
import { useMobileBreakpoint } from "@/hooks/useMobileBreakpoint";
import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
  TableEmptyRow,
} from "@/components/ui/table";
import { ListState, TableErrorRow, listStatus } from "@/components/ui/ListState";
import TruncatedText from "@/components/ui/TruncatedText";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import SortableTableHead from "@/components/ui/SortableTableHead";
import Pagination from "@/components/ui/Pagination";
import RunStatusBadge from "./RunStatusBadge";
import AutopilotRunBadge from "./AutopilotRunBadge";
import type { SortParam, PaginationParams } from "@/lib/types";

function SkeletonRows() {
  return (
    <>
      {Array.from({ length: 5 }).map((_, i) => (
        <TableRow key={i}>
          <TableCell><Skeleton className="h-4 w-32" /></TableCell>
          <TableCell><Skeleton className="h-4 w-32" /></TableCell>
          <TableCell><Skeleton className="h-4 w-24" /></TableCell>
          <TableCell><Skeleton className="h-5 w-20" /></TableCell>
          <TableCell><Skeleton className="h-4 w-24" /></TableCell>
        </TableRow>
      ))}
    </>
  );
}

function SkeletonCards() {
  return (
    <div className="space-y-3" data-testid="skeleton-cards">
      {Array.from({ length: 5 }).map((_, i) => (
        <Card key={i} className="p-4">
          <div className="flex items-center justify-between">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-5 w-20" />
          </div>
          <Skeleton className="mt-2 h-3 w-24" />
          <Skeleton className="mt-2 h-3 w-20" />
          <Skeleton className="mt-2 h-3 w-20" />
        </Card>
      ))}
    </div>
  );
}

interface RunListTableProps {
  status?: string;
}

export default function RunListTable({ status }: RunListTableProps) {
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<SortParam | null>(null);
  const isMobile = useMobileBreakpoint();
  const navigate = useNavigate();

  const pagination: PaginationParams = { page, size: 20, sort };
  const { data: pageData, isLoading, isError, error, refetch } = useRuns(status, undefined, pagination);

  const runs = pageData?.content;
  const listState = listStatus({ isLoading, isError, data: pageData }, runs?.length === 0);
  const errorMessage = `Failed to load runs: ${error?.message ?? "Unknown error"}`;

  return (
    <div data-testid="run-list-table">
      {isMobile ? (
        /* ── Mobile card layout ── */
        <div>
          {isLoading && <SkeletonCards />}

          {listState === "error" && (
            <ListState status="error" error={errorMessage} onRetry={() => refetch()} />
          )}

          {listState === "empty" && (
            <div className="py-12 text-center text-sm text-muted-foreground">
              No runs found.
            </div>
          )}

          {runs && runs.length > 0 && (
            <div className="space-y-3" data-testid="run-card-list">
              {runs.map((run) => (
                <Card
                  interactive
                  render={<Link to={`/runs/${run.id}`} />}
                  key={run.id}
                  data-testid="run-card"
                  className="block p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium">
                      {run.name ?? run.templateName}
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <AutopilotRunBadge autopilotId={run.autopilotId} />
                      <RunStatusBadge status={run.status} />
                    </div>
                  </div>
                  <p className="mt-1 truncate text-xs text-muted-foreground">
                    {run.name ? run.templateName : `run-${run.id.slice(0, 8)}`}
                  </p>
                  {run.softwareProject && (
                    <p className="mt-1 truncate text-xs text-muted-foreground">
                      {run.softwareProject.name}
                    </p>
                  )}
                  <p className="mt-1 text-xs text-muted-foreground">
                    {run.startedAt
                      ? formatDistanceToNow(new Date(run.startedAt), { addSuffix: true })
                      : "Not started"}
                  </p>
                </Card>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* ── Desktop table layout ── */
        <Table className="table-fixed">
          <TableHeader>
            <TableRow>
              <SortableTableHead className="w-48" label="Name" field="name" currentSort={sort} onSort={setSort} />
              <TableHead className="w-44">Template</TableHead>
              <TableHead className="w-36">Software Project</TableHead>
              <SortableTableHead className="w-28" label="Status" field="status" currentSort={sort} onSort={setSort} />
              <SortableTableHead className="w-36" label="Started" field="startedAt" currentSort={sort} onSort={setSort} />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <SkeletonRows />}

            {listState === "error" && (
              <TableErrorRow colSpan={5} message={errorMessage} onRetry={() => refetch()} />
            )}

            {listState === "empty" && <TableEmptyRow colSpan={5}>No runs found.</TableEmptyRow>}

            {runs?.map((run) => (
              <TableRow
                key={run.id}
                data-testid="run-row"
                data-run-id={run.id}
                className="cursor-pointer"
                role="link"
                tabIndex={0}
                onClick={() => navigate(`/runs/${run.id}`)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    navigate(`/runs/${run.id}`);
                  }
                }}
              >
                <TableCell className="text-sm">
                  {run.name != null ? (
                    <TruncatedText>{run.name}</TruncatedText>
                  ) : (
                    <span className="text-muted-foreground">-</span>
                  )}
                </TableCell>
                <TableCell className="text-sm">
                  <TruncatedText>{run.templateName}</TruncatedText>
                </TableCell>
                <TableCell className="text-sm">
                  {run.softwareProject
                    ? <TruncatedText>{run.softwareProject.name}</TruncatedText>
                    : <span className="text-muted-foreground">—</span>}
                </TableCell>
                <TableCell>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <AutopilotRunBadge autopilotId={run.autopilotId} />
                    <RunStatusBadge status={run.status} />
                  </div>
                </TableCell>
                <TableCell className="text-sm text-muted-foreground">
                  {run.startedAt
                    ? formatDistanceToNow(new Date(run.startedAt), { addSuffix: true })
                    : "-"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {pageData && (
        <Pagination
          page={pageData.number}
          totalPages={pageData.totalPages}
          onPageChange={setPage}
        />
      )}
    </div>
  );
}
