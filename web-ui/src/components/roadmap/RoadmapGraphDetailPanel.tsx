import { useState } from "react";
import { Link } from "react-router";
import { X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import EmptyState from "@/components/ui/EmptyState";
import MarkdownViewer from "@/components/ui/MarkdownViewer";
import { MetaLine } from "@/components/ui/MetaLine";
import { Property, PropertyList } from "@/components/ui/PropertyList";
import TaskRunHistoryList from "@/components/roadmap/TaskRunHistoryList";
import BlockingChainSection from "@/components/roadmap/BlockingChainSection";
import CrossEpicBlockerPicker from "@/components/roadmap/CrossEpicBlockerPicker";
import ReadinessBadge from "@/components/roadmap/ReadinessBadge";
import StageBadge from "@/components/roadmap/StageBadge";
import TaskStatusBadge from "@/components/roadmap/TaskStatusBadge";
import PriorityBadge from "@/components/roadmap/PriorityBadge";
import MilestoneBadge from "@/components/roadmap/MilestoneBadge";
import TargetDateField from "@/components/roadmap/TargetDateField";
import { useCreateDependency, useDeleteDependency } from "@/hooks/useDependencies";
import { useBlockingChain } from "@/hooks/useBlockingChain";
import { priorityMeta } from "@/lib/priorityMeta";
import { roadmapLevelMeta } from "@/lib/roadmapLevel";
import { storyRunFact } from "@/lib/storyRuns";
import { cn } from "@/lib/utils";
import type {
  EpicResponse,
  StoryResponse,
  TaskResponse,
  ExternalBlockerRef,
  DependencyEdgeResponse,
  BlockableItemType,
} from "@/lib/types";
import { SectionHeading, sectionHeadingVariants } from "@/components/ui/SectionHeading";

export type RoadmapDetailItem =
  | { itemType: "epic"; item: EpicResponse }
  | { itemType: "story"; item: StoryResponse }
  | { itemType: "task"; item: TaskResponse };

/** A Story or Task in the current Epic, in the shape the "add blocker" picker needs. */
export interface BlockableItemRef {
  id: string;
  itemType: BlockableItemType;
  title: string;
}

interface Props {
  detail: RoadmapDetailItem;
  epicId: string;
  /** Every intra-Epic "blocking" dependency edge (RoadmapGraphSnapshot.dependencies). */
  dependencies: DependencyEdgeResponse[];
  /**
   * Every item a Story/Task in the Epic can pick as a blocker in the "add
   * blocker" picker: the Epic's own Stories/Tasks, plus the Epic itself
   * (Epic-tier dependencies — the Epic is a candidate in its own right, see
   * `RoadmapGraphPage.buildBlockableItems`).
   */
  blockableItems: BlockableItemRef[];
  /**
   * The Epic graph's full external-blockers list (RoadmapGraphSnapshot.externalBlockers).
   *
   * Each entry carries `internalItemId` — the specific in-Epic Story/Task its
   * dependency edge touches — so callers pass the whole, unfiltered list and
   * this component narrows it per selected node (see `ExternalBlockersSection`
   * below). An Epic node has no single `internalItemId` to match against, so
   * it sees every external blocker in the Epic as summary context.
   */
  externalBlockers: ExternalBlockerRef[];
}

/**
 * One direction-labeled group of external-blocker badges (see
 * `ExternalBlockersSection`). Unlike the roadmap canvas's external node —
 * which dedups by identity and can end up representing edges of
 * both directions at once, forcing direction-neutral wording (see the
 * `RoadmapExternalNode` tooltip fix) — each `ExternalBlockerRef` here is a
 * single, un-deduped edge (`RoadmapGraph.tsx` passes `snapshot.externalBlockers`
 * straight through), so its `direction` can be shown accurately per badge.
 */
function ExternalBlockerGroup({
  heading,
  blockers,
}: {
  heading: string;
  blockers: ExternalBlockerRef[];
}) {
  return (
    <div className="space-y-2">
      <SectionHeading as="h3">{heading}</SectionHeading>
      <ul className="flex flex-wrap gap-2">
        {blockers.map((blocker) => (
          <li
            className="min-w-0"
            key={`${blocker.itemType}-${blocker.itemId}-${blocker.internalItemId}-${blocker.direction}`}
          >
            <Link
              to={`/roadmap/epics/${blocker.epicId}`}
              data-testid="roadmap-external-blocker-badge"
              className="text-xs text-primary wrap-anywhere hover:underline"
              title={`${blocker.title} (${blocker.epicTitle})`}
            >
              {blocker.title}{" "}
              <span className="text-muted-foreground">in {blocker.epicTitle}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * External-blockers sidebar section. Splits by `direction` into two
 * sub-groups — "Blocked by" (the external item blocks the selected in-Epic
 * item) and "Blocking" (the selected in-Epic item blocks the external item)
 * — instead of listing every entry under one undifferentiated heading, which
 * would tell the user the opposite of reality for a BLOCKED-direction entry
 * (see the regression tests below for the specific case this fixes).
 */
function ExternalBlockersSection({ blockers }: { blockers: ExternalBlockerRef[] }) {
  if (blockers.length === 0) return null;
  const blockingUs = blockers.filter((b) => b.direction === "BLOCKING");
  const weBlock = blockers.filter((b) => b.direction === "BLOCKED");
  return (
    <div data-testid="roadmap-external-blockers" className="space-y-2">
      {blockingUs.length > 0 && (
        <ExternalBlockerGroup heading="Blocked by (other Epics)" blockers={blockingUs} />
      )}
      {weBlock.length > 0 && (
        <ExternalBlockerGroup heading="Blocking (other Epics)" blockers={weBlock} />
      )}
    </div>
  );
}

/**
 * "Blocked by" management for a Story/Task node — lists existing blocking
 * edges (with a remove action) and a picker to add one. Not rendered for an
 * Epic node: every same-Epic item is a descendant of the Epic, and blocking a
 * container propagates the block to its descendants, so any within-Epic blocker
 * of the Epic is a self-cycle the backend rejects. An Epic is blocked only by
 * items in other Epics, offered separately via CrossEpicBlockerPicker.
 */
function BlockingDependenciesSection({
  itemType,
  itemId,
  epicId,
  dependencies,
  blockableItems,
}: {
  itemType: BlockableItemType;
  itemId: string;
  epicId: string;
  dependencies: DependencyEdgeResponse[];
  blockableItems: BlockableItemRef[];
}) {
  const createDependency = useCreateDependency(epicId);
  const deleteDependency = useDeleteDependency(epicId);
  const [selectedBlockerId, setSelectedBlockerId] = useState("");

  const blockedByEdges = dependencies.filter((d) => d.blockedItemId === itemId);
  const alreadyBlockedByIds = new Set(blockedByEdges.map((d) => d.blockingItemId));
  // Exclude the node itself (can't block itself) and any item that's already a
  // blocker — offering it again would just round-trip to the backend's
  // "dependency edge already exists" 400 with no useful explanation in the UI.
  const pickerOptions = blockableItems.filter(
    (i) => i.id !== itemId && !alreadyBlockedByIds.has(i.id),
  );

  // The trigger shows the item's label only when the Root knows it; without `items` it shows the id.
  const pickerItems = pickerOptions.map((o) => ({ value: o.id, label: `${o.title} (${o.itemType})` }));

  function titleFor(id: string): string {
    return blockableItems.find((i) => i.id === id)?.title ?? id;
  }

  function handleAdd() {
    const target = pickerOptions.find((i) => i.id === selectedBlockerId);
    if (!target) return;
    createDependency.mutate(
      {
        blockingItemType: target.itemType,
        blockingItemId: target.id,
        blockedItemType: itemType,
        blockedItemId: itemId,
      },
      { onSuccess: () => setSelectedBlockerId("") },
    );
  }

  return (
    <div data-testid="roadmap-blocking-dependencies" className="space-y-2">
      <SectionHeading as="h3">Blocked by</SectionHeading>
      {blockedByEdges.length === 0 ? (
        <EmptyState variant="inline" title="No blocking dependencies." />
      ) : (
        <ul className="flex flex-wrap gap-2">
          {blockedByEdges.map((edge) => (
            <li key={edge.id} className="min-w-0 max-w-full">
              <Badge
                variant="outline"
                data-testid="roadmap-blocking-dependency-badge"
                className="max-w-full shrink gap-1"
                title={titleFor(edge.blockingItemId)}
              >
                <span className="min-w-0 truncate">{titleFor(edge.blockingItemId)}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Remove dependency"
                  data-testid="roadmap-blocking-dependency-remove"
                  onClick={() => deleteDependency.mutate({ id: edge.id })}
                  disabled={deleteDependency.isPending}
                  className="ml-1 size-4 rounded-full text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3" />
                </Button>
              </Badge>
            </li>
          ))}
        </ul>
      )}

      {pickerOptions.length > 0 && (
        <div className="flex min-w-0 items-center gap-2">
          <Select
            value={selectedBlockerId}
            items={pickerItems}
            onValueChange={(v) => setSelectedBlockerId(v ?? "")}
          >
            <SelectTrigger
              data-testid="roadmap-add-blocker-select"
              aria-label="Add blocking dependency"
              size="sm"
              className="min-w-0 flex-1"
            >
              <SelectValue placeholder="Select an item…" />
            </SelectTrigger>
            <SelectContent>
              {pickerOptions.map((opt) => (
                <SelectItem key={opt.id} value={opt.id}>
                  {opt.title} ({opt.itemType})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="button"
            size="sm"
            className="shrink-0"
            data-testid="roadmap-add-blocker-submit"
            disabled={!selectedBlockerId || createDependency.isPending}
            onClick={handleAdd}
          >
            Add blocker
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * Roadmap Graph View detail panel — shown when a node (Epic/Story/Task) is
 * clicked in RoadmapGraph. Mirrors RunMonitorPage's node detail panel
 * conceptually, but a single component covers all three item types since
 * they share the same status + description shape.
 */
export default function RoadmapGraphDetailPanel({
  detail,
  epicId,
  dependencies,
  blockableItems,
  externalBlockers,
}: Props) {
  const { itemType, item } = detail;

  // Epics have no `readiness` field at all — Readiness is only ever computed
  // for a Story/Task, even though an Epic can now be an edge endpoint — so
  // this is only ever enabled for a BLOCKED Story/Task. Hooks
  // must be called unconditionally on every render, so the item-type/id
  // arguments are always computed (harmlessly unused when itemType is
  // "epic") and only `enabled` varies — mirrors the `itemType !== "epic" &&
  // <ReadinessBadge readiness={item.readiness} />` narrowing pattern used below.
  const chainQuery = useBlockingChain(
    itemType === "task" ? "task" : "story",
    item.id,
    itemType !== "epic" && item.readiness === "BLOCKED",
  );

  const meta = roadmapLevelMeta(itemType);
  const task = detail.itemType === "task" ? detail.item : null;
  const blocked = detail.itemType !== "epic" && detail.item.readiness === "BLOCKED";
  const href =
    detail.itemType === "epic"
      ? `/roadmap/epics/${detail.item.id}`
      : detail.itemType === "story"
        ? `/roadmap/epics/${detail.item.epicId}/stories/${detail.item.id}`
        : `/tasks/${detail.item.id}`;

  const fields = [];
  if (priorityMeta(item.priority)) {
    fields.push(
      <Property key="priority" label="Priority">
        <PriorityBadge priority={item.priority} data-testid="roadmap-detail-priority-badge" />
      </Property>,
    );
  }
  if (detail.itemType !== "task" && detail.item.targetDate) {
    fields.push(
      <Property key="target-date" label="Target date">
        <TargetDateField value={detail.item.targetDate} readOnly testId="roadmap-detail-target-date" />
      </Property>,
    );
  }
  if (detail.itemType === "epic" && detail.item.milestone) {
    fields.push(
      <Property key="milestone" label="Milestone">
        <MilestoneBadge milestone={detail.item.milestone} className="max-w-full" data-testid="roadmap-detail-milestone-badge" />
      </Property>,
    );
  }

  return (
    <div data-testid="roadmap-detail-panel" className="space-y-5">
      {/* The floating panel's ✕ sits over the header's top-right. */}
      <header className="space-y-2 pr-9">
        <span
          data-testid="roadmap-detail-item-type"
          className={cn(sectionHeadingVariants(), "flex items-center gap-1.5")}
        >
          <meta.Icon aria-hidden className={cn("size-3.5 shrink-0", meta.textClass)} />
          {meta.label}
        </span>
        <h2
          data-testid="roadmap-detail-title"
          tabIndex={-1}
          className="text-base font-[650] leading-snug wrap-anywhere"
        >
          {item.title}
        </h2>
        <MetaLine data-testid="roadmap-detail-status">
          {detail.itemType === "task" ? (
            <TaskStatusBadge status={detail.item.status} />
          ) : (
            <StageBadge stage={detail.item.stage} />
          )}
          {blocked && <ReadinessBadge readiness="BLOCKED" data-testid="roadmap-detail-readiness-badge" />}
          {task?.storyRun && <span data-testid="task-run-state">{storyRunFact(task.storyRun)}</span>}
          {detail.itemType !== "task" && (
            <span data-testid="roadmap-detail-progress">
              {detail.item.progress.doneTasks}/{detail.item.progress.totalTasks} tasks done
            </span>
          )}
        </MetaLine>
      </header>

      {fields.length > 0 && <PropertyList data-testid="roadmap-detail-properties">{fields}</PropertyList>}

      {itemType !== "epic" && (
        <BlockingDependenciesSection
          // Remount on item change so the uncommitted picker selection
          // (selectedBlockerId) can't leak from one node to the next — see
          // the regression test for the bug this prevents.
          key={item.id}
          itemType={itemType}
          itemId={item.id}
          epicId={epicId}
          dependencies={dependencies}
          blockableItems={blockableItems}
        />
      )}

      {blocked && (
        <BlockingChainSection
          chain={chainQuery.data}
          isLoading={chainQuery.isLoading}
          isError={chainQuery.isError}
          onRetry={() => chainQuery.refetch()}
        />
      )}

      <ExternalBlockersSection
        blockers={
          itemType === "epic"
            ? externalBlockers
            : externalBlockers.filter((b) => b.internalItemId === item.id)
        }
      />

      <CrossEpicBlockerPicker
        // Remount on item change so a half-made cross-Epic selection can't leak
        // across nodes, the same reason BlockingDependenciesSection is keyed.
        key={`cross-${item.id}`}
        blockedItemType={itemType}
        blockedItemId={item.id}
        currentEpicId={epicId}
      />

      <section data-testid="roadmap-detail-description" className="wrap-anywhere">
        <SectionHeading as="h3" className="mb-2">Description</SectionHeading>
        <MarkdownViewer content={item.description} variant="body" headingLevel={4} />
      </section>

      {task && (
        <section>
          <SectionHeading as="h3" className="mb-2">
            Run history
            {task.totalRunCount > task.recentRuns.length && (
              <span data-testid="roadmap-detail-run-history-total" className="ml-1 font-normal normal-case tracking-normal">
                (showing {task.recentRuns.length} of {task.totalRunCount})
              </span>
            )}
          </SectionHeading>
          {/* Embedded on the graph response itself — no follow-up
              request needed just to show recent runs. */}
          <TaskRunHistoryList runs={task.recentRuns} isLoading={false} />
        </section>
      )}

      <Link
        data-testid="roadmap-detail-open-link"
        to={href}
        className="inline-block text-sm text-primary hover:underline"
      >
        Open the {meta.label}
      </Link>
    </div>
  );
}
