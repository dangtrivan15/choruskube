import { useState } from "react";
import { Link } from "react-router";
import { formatDistanceToNow } from "date-fns";
import { Plus, FileUp, GitBranch, Layers, Network, Milestone as MilestoneIcon } from "lucide-react";
import Authorized from "@/components/Authorized";
import { useEpics } from "@/hooks/useEpics";
import { useMilestones } from "@/hooks/useMilestones";
import { useRoadmapSubscription } from "@/hooks/useRoadmapSubscription";
import type { SortParam, PaginationParams, Priority } from "@/lib/types";
import { Button, buttonVariants } from "@/components/ui/button";
import { MetaLine } from "@/components/ui/MetaLine";
import { priorityMeta } from "@/lib/priorityMeta";
import { enterStyle } from "@/lib/motion";
import { usePageEnter } from "@/hooks/usePageEnter";
import { ListRow } from "@/components/ui/ListRow";
import { Skeleton } from "@/components/ui/skeleton";
import { ListState, listStatus } from "@/components/ui/ListState";
import TruncatedText from "@/components/ui/TruncatedText";
import Pagination from "@/components/ui/Pagination";
import SortDropdown from "@/components/ui/SortDropdown";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import CreateEpicDialog from "@/components/roadmap/CreateEpicDialog";
import ImportRoadmapDialog from "@/components/roadmap/ImportRoadmapDialog";
import RoadmapReadyToggle from "@/components/roadmap/RoadmapReadyToggle";
import PriorityFilter from "@/components/roadmap/PriorityFilter";
import RoadmapViewControls from "@/components/roadmap/RoadmapViewControls";
import PriorityBadge from "@/components/roadmap/PriorityBadge";
import StageBadge from "@/components/roadmap/StageBadge";
import MilestoneBadge from "@/components/roadmap/MilestoneBadge";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";

const SORT_OPTIONS = [
  { label: "Newest first", field: "createdAt", direction: "desc" as const },
  { label: "Oldest first", field: "createdAt", direction: "asc" as const },
  { label: "Title A-Z", field: "title", direction: "asc" as const },
  { label: "Title Z-A", field: "title", direction: "desc" as const },
  // Server-side `?sort=priority,{asc|desc}`. Descending is High→Low because the
  // backend enum orders low < medium < high.
  { label: "Priority (High→Low)", field: "priority", direction: "desc" as const },
  { label: "Priority (Low→High)", field: "priority", direction: "asc" as const },
];

interface MilestoneFilterProps {
  /** The active Milestone filter (an id), or `undefined` for "All" (no filtering). */
  value: string | undefined;
  onChange: (value: string | undefined) => void;
}

/**
 * Roadmap toolbar "milestone" filter — an All option plus one per Milestone in the org. The
 * options come from `useMilestones()`, unscoped, because the Epic list spans every software project.
 */
function MilestoneFilter({ value, onChange }: MilestoneFilterProps) {
  const { data } = useMilestones();
  const milestones = data?.content ?? [];

  return (
    <SegmentedControl
      data-testid="milestone-filter"
      aria-label="Filter by milestone"
      className="max-w-64"
      value={value ?? "all"}
      onValueChange={(next) => onChange(next === "all" ? undefined : next)}
      options={[
        { value: "all", label: "All", "data-testid": "milestone-filter-all" },
        ...milestones.map((m) => ({
          value: m.id,
          label: m.name,
          title: m.name,
          className: "max-w-32 truncate",
          "data-testid": `milestone-filter-${m.id}`,
        })),
      ]}
    />
  );
}


/**
 * Roadmap — the Epic list. Drilling into an Epic (Story list) or a Story
 * (Task list) navigates to its own route; there is no master-detail split
 * here anymore, since the hierarchy has three more levels below this one.
 */
export default function RoadmapPage() {
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<SortParam | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [readyOnly, setReadyOnly] = useState(false);
  const [priority, setPriority] = useState<Priority | undefined>(undefined);
  const [milestoneFilter, setMilestoneFilter] = useState<string | undefined>(undefined);

  const pagination: PaginationParams = { page, size: 20, sort };
  const { data: pageData, isLoading, isError, refetch } = useEpics(undefined, pagination, readyOnly, priority, milestoneFilter);
  const epics = pageData?.content;
  const status = listStatus({ isLoading, isError, data: pageData }, epics?.length === 0);
  useRoadmapSubscription();
  const pageEnter = usePageEnter(status !== "loading");

  const emptyTitle =
    readyOnly && priority ? (
      <>
        No epics match the current filters. Try turning off the &ldquo;Ready to start&rdquo; filter or clearing the
        priority filter.
      </>
    ) : readyOnly ? (
      <>No epics currently have ready work. Try turning off the &ldquo;Ready to start&rdquo; filter.</>
    ) : priority ? (
      <>No epics match the selected priority. Try clearing the priority filter.</>
    ) : (
      <>No epics yet. Click &ldquo;New Epic&rdquo; to create one.</>
    );

  return (
    <PageShell fill {...pageEnter}>
      <PageHeader
        title="Roadmap"
        data-testid="roadmap-heading"
        enterIndex={0}
        toolbar={
          <>
            <RoadmapReadyToggle checked={readyOnly} onChange={setReadyOnly} />
            <PriorityFilter value={priority} onChange={setPriority} />
            <MilestoneFilter value={milestoneFilter} onChange={setMilestoneFilter} />
            <div className="ml-auto">
              <SortDropdown options={SORT_OPTIONS} currentSort={sort} onSort={setSort} />
            </div>
          </>
        }
      >
        <RoadmapViewControls level="epic" view="list" />
        <Link
          to="/roadmap/milestones"
          data-testid="roadmap-milestones-link"
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          <MilestoneIcon aria-hidden className="size-4" />
          Milestones
        </Link>
        <Authorized require="canOperate">
          <Button data-testid="import-roadmap-button" size="sm" variant="outline" onClick={() => setImportOpen(true)}>
            <FileUp aria-hidden className="size-4" />
            Import JSON
          </Button>
          <Button data-testid="new-epic-button" size="sm" onClick={() => setCreateOpen(true)}>
            <Plus aria-hidden className="size-4" />
            New Epic
          </Button>
        </Authorized>
      </PageHeader>

      <div data-testid="epic-list" className="mt-4 flex-1 overflow-y-auto pb-2.5">
        <ListState
          status={status}
          loading={
            <>
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="p-3">
                  <Skeleton className="h-4 w-3/4 mb-2" />
                  <Skeleton className="h-3 w-1/3" />
                </div>
              ))}
            </>
          }
          error="Failed to load epics."
          onRetry={() => refetch()}
          empty={{ title: emptyTitle, "data-testid": "epic-list-empty" }}
        >
          {epics?.map((epic, i) => {
            const sp = epic.softwareProject;
            const Icon = sp.type === "repo_group" ? Layers : GitBranch;
            return (
              <ListRow key={epic.id} data-testid="epic-item" className="motion-enter" style={enterStyle(1 + i)}>
                <Link to={`/roadmap/epics/${epic.id}`} className="min-w-0 flex-1">
                  <TruncatedText as="div" className="font-medium text-sm">
                    {epic.title}
                  </TruncatedText>
                  <MetaLine className="mt-1" data-testid="epic-item-meta">
                    <StageBadge stage={epic.stage} data-testid="epic-stage-badge" />
                    {priorityMeta(epic.priority) && (
                      <PriorityBadge priority={epic.priority} size="compact" data-testid="epic-priority-badge" />
                    )}
                    {epic.milestone && (
                      <MilestoneBadge milestone={epic.milestone} size="compact" data-testid="epic-milestone-badge" />
                    )}
                    <span data-testid="epic-progress">
                      {epic.progress.doneTasks}/{epic.progress.totalTasks} tasks done
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Icon aria-hidden className="size-3" />
                      {sp.name}
                    </span>
                    <span>{formatDistanceToNow(new Date(epic.createdAt), { addSuffix: true })}</span>
                  </MetaLine>
                </Link>
                <Link
                  to={`/roadmap/epics/${epic.id}/graph`}
                  data-testid="epic-graph-link"
                  aria-label={`View graph for ${epic.title}`}
                  className={buttonVariants({ variant: "ghost", size: "xs" })}
                >
                  <Network aria-hidden className="size-3.5" />
                  Graph
                </Link>
              </ListRow>
            );
          })}
        </ListState>
      </div>

      {pageData && (
        <div className="p-2">
          <Pagination page={pageData.number} totalPages={pageData.totalPages} onPageChange={setPage} />
        </div>
      )}

      <CreateEpicDialog open={createOpen} onOpenChange={setCreateOpen} />
      <ImportRoadmapDialog open={importOpen} onOpenChange={setImportOpen} />
    </PageShell>
  );
}
