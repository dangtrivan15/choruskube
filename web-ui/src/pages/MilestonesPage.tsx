import { Fragment, useState } from "react";
import { ChevronDown, ChevronRight, Trash2, Plus, Pencil } from "lucide-react";
import { Link } from "react-router";
import Authorized from "@/components/Authorized";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import { usePageEnter } from "@/hooks/usePageEnter";
import { enterStyle } from "@/lib/motion";
import { useMilestones, useDeleteMilestone, useMilestoneAtRiskItems } from "@/hooks/useMilestones";
import { useSoftwareProjects } from "@/hooks/useSoftwareProjects";
import {
  Table,
  TableBody,
  TableCell,
  TableEmptyRow,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { InlineLoading, ListState, TableErrorRow, listStatus } from "@/components/ui/ListState";
import { Pill } from "@/components/ui/Pill";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import TruncatedText from "@/components/ui/TruncatedText";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { apiErrorMessage } from "@/lib/api";
import CreateMilestoneDialog from "@/components/roadmap/CreateMilestoneDialog";
import EditMilestoneDialog from "@/components/roadmap/EditMilestoneDialog";
import MilestoneProgressBar from "@/components/roadmap/MilestoneProgressBar";
import AtRiskBadge from "@/components/roadmap/AtRiskBadge";
import type { MilestoneResponse } from "@/lib/types";

/** Total column count of the Milestone table — the `colSpan` the at-risk drill-down row spans. */
const COLUMN_COUNT = 7;

/**
 * At-risk drill-down row for one Milestone, rendered only while that row is expanded. Fetches
 * `GET /milestones/{id}/at-risk-items` lazily via `useMilestoneAtRiskItems(milestoneId, true)` —
 * nothing is fetched for rows that are never expanded.
 */
function AtRiskDrillDownRow({ milestoneId }: { milestoneId: string }) {
  const q = useMilestoneAtRiskItems(milestoneId, true);
  const items = q.data?.items ?? [];

  return (
    <TableRow data-testid="milestone-at-risk-drilldown" className="hover:bg-transparent">
      <TableCell colSpan={COLUMN_COUNT} className="bg-well">
        <ListState
          status={listStatus(q, items.length === 0)}
          loading={<InlineLoading label="Loading at-risk items..." />}
          error="Failed to load at-risk items."
          errorTestId="milestone-at-risk-error"
          onRetry={() => q.refetch()}
          empty={{
            variant: "inline",
            title: "No at-risk items.",
            className: "text-xs",
            "data-testid": "milestone-at-risk-empty",
          }}
        >
          <ul className="flex flex-col gap-1">
            {items.map((item) => (
              <li key={item.id} data-testid="milestone-at-risk-item" className="flex items-center gap-3 text-xs">
                <Pill tone="neutral" size="compact">
                  {item.tier}
                </Pill>{" "}
                <TruncatedText className="flex-1">{item.title}</TruncatedText>{" "}
                <span className="text-muted-foreground">{item.targetDate}</span>{" "}
                <span className="text-muted-foreground">{item.status.replace(/_/g, " ")}</span>
              </li>
            ))}
          </ul>
        </ListState>
      </TableCell>
    </TableRow>
  );
}

/**
 * Milestone management surface (list/create/edit/delete) — the org-wide equivalent of
 * `RepoGroupsTab` for Milestones. Unlike `RepoGroupsTab`, this is a standalone
 * routed page (`/roadmap/milestones`), reached from `RoadmapPage`'s toolbar, not a navigation
 * menu entry — mirroring how Board/Timeline are in-page links rather than their own nav item.
 */
export default function MilestonesPage() {
  const { data: milestonesPage, isLoading, isError, refetch } = useMilestones();
  const milestones = milestonesPage?.content ?? [];
  const status = listStatus({ isLoading, isError, data: milestonesPage }, milestones.length === 0);
  const { data: projects } = useSoftwareProjects();
  const projectNameById = new Map((projects ?? []).map((p) => [p.id, p.name]));

  const deleteMut = useDeleteMilestone();

  const [createOpen, setCreateOpen] = useState(false);
  const [editingMilestone, setEditingMilestone] = useState<MilestoneResponse | null>(null);
  const [deletingMilestone, setDeletingMilestone] = useState<MilestoneResponse | null>(null);
  // At most one Milestone's at-risk drill-down is expanded at a time — mirrors how only one
  // Create/Edit dialog can be open at once.
  const [expandedMilestoneId, setExpandedMilestoneId] = useState<string | null>(null);
  const pageEnter = usePageEnter(status !== "loading");

  function handleDelete() {
    if (!deletingMilestone) return;
    deleteMut.mutate(deletingMilestone.id, {
      onSuccess: () => setDeletingMilestone(null),
    });
  }

  return (
    <PageShell {...pageEnter}>
      <PageHeader
        title="Milestones"
        data-testid="milestones-heading"
        enterIndex={0}
        breadcrumb={
          <nav aria-label="Roadmap">
            <Link
              to="/roadmap"
              data-testid="milestones-breadcrumb-roadmap"
              className="text-primary hover:underline"
            >
              Roadmap
            </Link>
          </nav>
        }
      >
        <Authorized require="canOperate">
          <Button data-testid="new-milestone-button" size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="size-4" />
            New Milestone
          </Button>
        </Authorized>
      </PageHeader>

      <div className="motion-enter" style={enterStyle(1)}>
        <Table className="table-fixed" data-testid="milestone-list">
          <TableHeader>
            <TableRow>
              <TableHead className="w-56">Name</TableHead>
              <TableHead className="w-48">Software Project</TableHead>
              <TableHead className="w-24">Epics</TableHead>
              <TableHead className="w-40">Progress</TableHead>
              <TableHead className="w-32">At Risk</TableHead>
              <TableHead className="hidden w-40 md:table-cell">Created</TableHead>
              <TableHead className="w-24" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading &&
              Array.from({ length: 3 }).map((_, i) => (
                <TableRow key={i}>
                  <TableCell><Skeleton className="h-4 w-32" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-10" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                  <TableCell><Skeleton className="h-4 w-16" /></TableCell>
                  <TableCell className="hidden md:table-cell"><Skeleton className="h-4 w-24" /></TableCell>
                  <TableCell />
                </TableRow>
              ))}
            {milestones.map((m) => {
              const expanded = expandedMilestoneId === m.id;
              const hasAtRiskItems = m.atRiskItemCount > 0;
              return (
                <Fragment key={m.id}>
                  <TableRow data-testid="milestone-item">
                    <TableCell className="font-medium">
                      <TruncatedText>{m.name}</TruncatedText>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      <TruncatedText>{projectNameById.get(m.softwareProjectId) ?? "—"}</TruncatedText>
                    </TableCell>
                    <TableCell data-testid="milestone-epic-count" className="text-muted-foreground">
                      {m.epicCount}
                    </TableCell>
                    <TableCell data-testid="milestone-progress-cell">
                      <div className="flex items-center gap-2">
                        <MilestoneProgressBar progress={m.progress} data-testid="milestone-progress-bar" />
                        <span className="whitespace-nowrap text-xs text-muted-foreground">
                          {m.progress.doneTasks}/{m.progress.totalTasks}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell data-testid="milestone-at-risk-cell">
                      {hasAtRiskItems ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          data-testid="milestone-at-risk-toggle"
                          aria-expanded={expanded}
                          onClick={() => setExpandedMilestoneId(expanded ? null : m.id)}
                        >
                          {expanded ? (
                            <ChevronDown className="size-3 text-muted-foreground" />
                          ) : (
                            <ChevronRight className="size-3 text-muted-foreground" />
                          )}
                          <AtRiskBadge
                            atRisk={m.atRisk}
                            count={m.atRiskItemCount}
                            data-testid="milestone-at-risk-badge"
                          />
                        </Button>
                      ) : (
                        <AtRiskBadge
                          atRisk={m.atRisk}
                          count={m.atRiskItemCount}
                          data-testid="milestone-at-risk-badge"
                        />
                      )}
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground md:table-cell">
                      <RelativeTime date={m.createdAt} />
                    </TableCell>
                    <TableCell>
                      <Authorized require="canAdmin">
                        <div className="flex gap-1">
                          <Button
                            data-testid="milestone-edit-button"
                            aria-label={`Edit ${m.name}`}
                            variant="ghost"
                            size="icon"
                            onClick={() => setEditingMilestone(m)}
                          >
                            <Pencil className="size-4" />
                          </Button>
                          <Button
                            data-testid="milestone-delete-button"
                            aria-label={`Delete ${m.name}`}
                            variant="ghost"
                            size="icon"
                            onClick={() => setDeletingMilestone(m)}
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        </div>
                      </Authorized>
                    </TableCell>
                  </TableRow>
                  {expanded && <AtRiskDrillDownRow milestoneId={m.id} />}
                </Fragment>
              );
            })}
            {status === "error" && (
              <TableErrorRow colSpan={100} message="Failed to load milestones." onRetry={() => refetch()} />
            )}
            {status === "empty" && (
              <TableEmptyRow colSpan={100} data-testid="milestone-list-empty">
                No milestones yet. Click "New Milestone" to create one.
              </TableEmptyRow>
            )}
          </TableBody>
        </Table>
      </div>

      <CreateMilestoneDialog open={createOpen} onOpenChange={setCreateOpen} />

      <EditMilestoneDialog
        milestone={editingMilestone}
        open={editingMilestone !== null}
        onOpenChange={(open) => {
          if (!open) setEditingMilestone(null);
        }}
      />

      <ConfirmDialog
        open={deletingMilestone !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeletingMilestone(null);
            deleteMut.reset();
          }
        }}
        title="Delete Milestone"
        description={
          <>
            Are you sure you want to delete &ldquo;{deletingMilestone?.name}&rdquo;? Its Epics will
            be un-tagged, not deleted.
          </>
        }
        confirmLabel="Delete"
        pendingLabel="Deleting..."
        pending={deleteMut.isPending}
        error={
          deleteMut.isError ? apiErrorMessage(deleteMut.error, "Failed to delete milestone.") : null
        }
        onConfirm={handleDelete}
        confirmTestId="delete-milestone-confirm"
      />
    </PageShell>
  );
}
