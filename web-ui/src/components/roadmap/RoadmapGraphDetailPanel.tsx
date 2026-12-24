import { useState } from "react";
import { Link } from "react-router";
import { ExternalLink, X } from "lucide-react";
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
import TaskRunHistoryList from "@/components/roadmap/TaskRunHistoryList";
import BlockingChainSection from "@/components/roadmap/BlockingChainSection";
import CrossEpicBlockerPicker from "@/components/roadmap/CrossEpicBlockerPicker";
import ReadinessBadge from "@/components/roadmap/ReadinessBadge";
import StageBadge from "@/components/roadmap/StageBadge";
import TaskStatusBadge from "@/components/roadmap/TaskStatusBadge";
import PriorityBadge from "@/components/roadmap/PriorityBadge";
import { useCreateDependency, useDeleteDependency } from "@/hooks/useDependencies";
import { useBlockingChain } from "@/hooks/useBlockingChain";
import { roadmapLevelMeta } from "@/lib/roadmapLevel";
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
            key={`${blocker.itemType}-${blocker.itemId}-${blocker.internalItemId}-${blocker.direction}`}
          >
            <Link
              to={`/roadmap/epics/${blocker.epicId}`}
              data-testid="roadmap-external-blocker-badge"
              className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
              title={`${blocker.title} (${blocker.epicTitle})`}
            >
              <ExternalLink className="size-3" />
              {blocker.title}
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
    <div data-testid="roadmap-external-blockers" className="pt-3 space-y-2">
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
    <div data-testid="roadmap-blocking-dependencies" className="pt-3 space-y-2">
      <SectionHeading as="h3">Blocked by</SectionHeading>
      {blockedByEdges.length === 0 ? (
        <EmptyState variant="inline" title="No blocking dependencies." />
      ) : (
        <ul className="flex flex-wrap gap-2">
          {blockedByEdges.map((edge) => (
            <li key={edge.id}>
              <Badge variant="outline" data-testid="roadmap-blocking-dependency-badge" className="gap-1">
                {titleFor(edge.blockingItemId)}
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
        <div className="flex items-center gap-2">
          <Select
            value={selectedBlockerId}
            onValueChange={(v) => setSelectedBlockerId(v ?? "")}
          >
            <SelectTrigger
              data-testid="roadmap-add-blocker-select"
              aria-label="Add blocking dependency"
              size="sm"
              className="w-auto"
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

  return (
    <div data-testid="roadmap-detail-panel" className="p-4 space-y-4">
      <div className="space-y-2">
        <span
          data-testid="roadmap-detail-item-type"
          className={sectionHeadingVariants()}
        >
          {roadmapLevelMeta(itemType).label}
        </span>
        <h2 data-testid="roadmap-detail-title" className="text-lg font-semibold break-words">
          {item.title}
        </h2>
        <div data-testid="roadmap-detail-status" className="flex items-center gap-2">
          {detail.itemType === "task" ? (
            <TaskStatusBadge status={detail.item.status} storyRun={detail.item.storyRun} />
          ) : (
            <StageBadge stage={detail.item.stage} />
          )}
          {itemType !== "task" && (
            <PriorityBadge priority={item.priority} data-testid="roadmap-detail-priority-badge" />
          )}
          {itemType !== "epic" && (
            <ReadinessBadge readiness={item.readiness} data-testid="roadmap-detail-readiness-badge" />
          )}
        </div>
      </div>

      <div data-testid="roadmap-detail-description">
        <SectionHeading as="h3" className="mb-2">Description</SectionHeading>
        <MarkdownViewer content={item.description} maxHeight="max-h-48" />
      </div>

      {itemType === "task" && (
        <div className="pt-3">
          <SectionHeading as="h3" className="mb-2">
            Run history
            {item.totalRunCount > item.recentRuns.length && (
              <span data-testid="roadmap-detail-run-history-total" className="ml-1 font-normal normal-case tracking-normal">
                (showing {item.recentRuns.length} of {item.totalRunCount})
              </span>
            )}
          </SectionHeading>
          {/* Embedded on the graph response itself — no follow-up
              request needed just to show recent runs. */}
          <TaskRunHistoryList runs={item.recentRuns} isLoading={false} />
          <Link
            to={`/tasks/${item.id}`}
            className="mt-2 inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            <ExternalLink className="size-3" />
            Open Task detail{item.totalRunCount > item.recentRuns.length ? " for full run history" : ""}
          </Link>
        </div>
      )}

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

      <CrossEpicBlockerPicker
        // Remount on item change so a half-made cross-Epic selection can't leak
        // across nodes, the same reason BlockingDependenciesSection is keyed.
        key={`cross-${item.id}`}
        blockedItemType={itemType}
        blockedItemId={item.id}
        currentEpicId={epicId}
      />

      <ExternalBlockersSection
        blockers={
          itemType === "epic"
            ? externalBlockers
            : externalBlockers.filter((b) => b.internalItemId === item.id)
        }
      />

      {itemType !== "epic" && item.readiness === "BLOCKED" && (
        <BlockingChainSection
          chain={chainQuery.data}
          isLoading={chainQuery.isLoading}
          isError={chainQuery.isError}
          onRetry={() => chainQuery.refetch()}
        />
      )}
    </div>
  );
}
