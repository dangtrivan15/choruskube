import { useRef, useState } from "react";
import { Pause, Play, XCircle, Pencil, Check, X, MoreVertical, GitBranch } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import TruncatedText from "@/components/ui/TruncatedText";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { usePauseRun, useResumeRun, useCancelRun, useRenameRun } from "@/hooks/useRuns";
import { MetaLine } from "@/components/ui/MetaLine";
import RoadmapBreadcrumb from "@/components/roadmap/RoadmapBreadcrumb";
import TaskStatusBadge from "@/components/roadmap/TaskStatusBadge";
import { useHasChanged } from "@/hooks/useHasChanged";
import { enterStyle } from "@/lib/motion";
import { isTerminalRunStatus } from "@/lib/runStatus";
import { runTitle } from "@/lib/runTitle";
import { shortRunId } from "@/lib/storyRuns";
import RunStatusBadge from "./RunStatusBadge";
import RunMeta from "./RunMeta";
import Authorized from "@/components/Authorized";
import AutopilotRunBadge from "./AutopilotRunBadge";
import type { GateStampResponse, RunResponse } from "@/lib/types";

interface RunHeaderProps {
  run: RunResponse;
  /** Phone tier — a compact single row with lifecycle actions behind a "⋯" menu. */
  compact?: boolean;
  /** The run's pending approval stamp, shown on the meta line. */
  heldApproval?: GateStampResponse | null;
  /** Selects a node in the graph; the header's own actions reach a node through it. */
  onSelectNode: (nodeId: string) => void;
}

const PAGE_TITLE_CLASS = "text-[19px] leading-snug font-[650] tracking-[-0.01em]";

export default function RunHeader({ run, compact = false, heldApproval }: RunHeaderProps) {
  const pauseMutation = usePauseRun(run.id);
  const resumeMutation = useResumeRun(run.id);
  const cancelMutation = useCancelRun(run.id);
  const renameMutation = useRenameRun(run.id);

  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState("");
  // Set when "Rename" is chosen; consumed by the menu's `finalFocus` override below.
  const pendingRenameRef = useRef(false);

  const isTerminal = isTerminalRunStatus(run.status);
  const title = runTitle(run);
  const statusChanged = useHasChanged(run.status);

  function startEditing() {
    setEditValue(run.name ?? "");
    setIsEditing(true);
  }

  function cancelEditing() {
    setIsEditing(false);
    setEditValue("");
  }

  function saveRename() {
    const trimmed = editValue.trim();
    if (trimmed && trimmed !== run.name) {
      renameMutation.mutate(trimmed);
    }
    setIsEditing(false);
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter") saveRename();
    if (e.key === "Escape") cancelEditing();
  }

  const renameInput = isEditing && (
    <div className="flex items-center gap-1">
      <Input
        type="text"
        value={editValue}
        onChange={(e) => setEditValue(e.target.value)}
        onKeyDown={handleKeyDown}
        maxLength={30}
        autoFocus
        className="h-auto px-2 py-0.5 text-sm font-semibold"
      />
      <Button variant="ghost" size="icon" className="size-6" onClick={saveRename}>
        <Check className="size-3.5" />
      </Button>
      <Button variant="ghost" size="icon" className="size-6" onClick={cancelEditing}>
        <X className="size-3.5" />
      </Button>
    </div>
  );

  // The key remounts the badge, so its dot pops only on a real change.
  const statusBadge = (
    <RunStatusBadge
      key={run.status}
      status={run.status}
      data-testid="run-header-status"
      className={statusChanged ? "motion-pop" : undefined}
    />
  );
  const announcement = (
    <p role="status" data-testid="run-status-announcement" className="sr-only">
      {statusChanged ? `Run status: ${run.status.replace(/_/g, " ")}` : ""}
    </p>
  );

  if (compact) {
    return (
      <header className="motion-enter flex min-w-0 flex-col gap-1 px-3 pt-2" style={enterStyle(0)}>
        <div className="flex items-center gap-2">
          {isEditing ? (
            <div className="min-w-0 flex-1">{renameInput}</div>
          ) : (
            <TruncatedText
              as="h1"
              data-testid="run-header-title"
              className="min-w-0 flex-1 text-base font-[650]"
            >
              {title}
            </TruncatedText>
          )}
          {statusBadge}
          <Authorized require="canOperate">
            <DropdownMenu>
              <DropdownMenuTrigger
                data-testid="run-actions-menu-trigger"
                aria-label="Run actions"
                render={<Button variant="ghost" size="icon-sm" />}
              >
                <MoreVertical className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                // Returning focus to the trigger after Rename would blur the rename input and, on a
                // phone, dismiss the keyboard the instant it appears.
                finalFocus={() => {
                  if (pendingRenameRef.current) {
                    pendingRenameRef.current = false;
                    return false;
                  }
                  return true;
                }}
              >
                <DropdownMenuItem
                  data-testid="run-rename-menu-item"
                  onClick={() => {
                    pendingRenameRef.current = true;
                    startEditing();
                  }}
                >
                  Rename
                </DropdownMenuItem>
                {run.status === "running" && (
                  <DropdownMenuItem data-testid="run-pause-button" onClick={() => pauseMutation.mutate()}>
                    <Pause className="size-3.5" />
                    Pause
                  </DropdownMenuItem>
                )}
                {run.status === "paused" && (
                  <DropdownMenuItem data-testid="run-resume-button" onClick={() => resumeMutation.mutate()}>
                    <Play className="size-3.5" />
                    Resume
                  </DropdownMenuItem>
                )}
                  {!isTerminal && (
                  <DropdownMenuItem
                    data-testid="run-cancel-button"
                    variant="destructive"
                    onClick={() => cancelMutation.mutate()}
                  >
                    <XCircle className="size-3.5" />
                    Cancel
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </Authorized>
        </div>
        <MetaLine>
          {title !== run.templateName && run.templateName}
          <span className="font-mono">{shortRunId(run.id)}</span>
          {run.autopilotId != null && <AutopilotRunBadge autopilotId={run.autopilotId} />}
        </MetaLine>
        {announcement}
      </header>
    );
  }

  const lead = run.softwareProject ? (
    <span data-testid="run-summary-software-project" className="flex min-w-0 items-center gap-1 text-muted-foreground">
      <GitBranch className="size-3.5" aria-hidden="true" />
      <TruncatedText>{run.softwareProject.name}</TruncatedText>
    </span>
  ) : undefined;
  const leaf = run.story && title === run.story.title ? "level" : "title";
  const breadcrumb = run.task ? (
    <RoadmapBreadcrumb lead={lead} task={run.task} variant="inline" className="min-w-0 shrink" />
  ) : run.story ? (
    <RoadmapBreadcrumb lead={lead} story={run.story} leaf={leaf} variant="inline" className="min-w-0 shrink" />
  ) : lead ? (
    <RoadmapBreadcrumb lead={lead} variant="inline" className="min-w-0 shrink" />
  ) : null;

  return (
    <header
      data-testid="run-summary"
      data-variant="header"
      className="motion-enter flex min-w-0 flex-col gap-1.5"
      style={enterStyle(0)}
    >
      {breadcrumb && (
        <div data-slot="run-header-breadcrumb" className="flex min-w-0 items-center gap-2 text-xs">
          {breadcrumb}
          {run.task && (
            <span data-testid="run-summary-task-status">
              <TaskStatusBadge status={run.task.status} />
            </span>
          )}
        </div>
      )}
      <div data-slot="run-header-row" className="flex min-w-0 items-start gap-4">
        {isEditing ? (
          <div className="min-w-0 flex-1">{renameInput}</div>
        ) : (
          <>
            <TruncatedText
              as="h1"
              lines={2}
              data-testid="run-header-title"
              className={`min-w-0 flex-1 ${PAGE_TITLE_CLASS}`}
            >
              {title}
            </TruncatedText>
            <Authorized require="canOperate">
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={startEditing}
                aria-label="Rename run"
                className="text-muted-foreground hover:text-foreground"
              >
                <Pencil className="size-3" />
              </Button>
            </Authorized>
          </>
        )}
        {!isTerminal && (
          <Authorized require="canOperate">
            <div className="flex shrink-0 items-center gap-2">
              {run.status === "running" && (
                <Button
                  data-testid="run-pause-button"
                  variant="outline"
                  size="sm"
                  onClick={() => pauseMutation.mutate()}
                  disabled={pauseMutation.isPending}
                >
                  <Pause className="size-3.5" data-icon="inline-start" />
                  Pause
                </Button>
              )}

              {run.status === "paused" && (
                <Button
                  data-testid="run-resume-button"
                  variant="outline"
                  size="sm"
                  onClick={() => resumeMutation.mutate()}
                  disabled={resumeMutation.isPending}
                >
                  <Play className="size-3.5" data-icon="inline-start" />
                  Resume
                </Button>
              )}

              <Button
                data-testid="run-cancel-button"
                variant="destructive"
                size="sm"
                onClick={() => cancelMutation.mutate()}
                disabled={cancelMutation.isPending}
              >
                <XCircle className="size-3.5" data-icon="inline-start" />
                Cancel
              </Button>
            </div>
          </Authorized>
        )}
      </div>
      <RunMeta run={run} title={title} status={statusBadge} heldApproval={heldApproval} />
      {announcement}
    </header>
  );
}
