import { useEffect, useRef, useState } from "react";
import { ClipboardCheck, MoreHorizontal, Pause, Play, RotateCcw, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import Authorized from "@/components/Authorized";
import { usePauseRun, useResumeRun, useCancelRun, useRetryNode } from "@/hooks/useRuns";
import { apiErrorMessage } from "@/lib/api";
import { canCancelRun, canPauseRun, primaryRunAction } from "@/lib/runActions";
import type { RunResponse } from "@/lib/types";

interface RunActionsProps {
  run: RunResponse;
  /** Phone tier: Retry loses its node name and Review is left to the summary bar. */
  compact: boolean;
  onRename: () => void;
  onSelectNode: (nodeId: string) => void;
}

/** The one action the run's state calls for, and a ⋯ menu for the rest. */
export default function RunActions({ run, compact, onRename, onSelectNode }: RunActionsProps) {
  const retryMutation = useRetryNode(run.id);
  const resumeMutation = useResumeRun(run.id);
  const pauseMutation = usePauseRun(run.id);
  const cancelMutation = useCancelRun(run.id);
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Set when "Rename" is chosen; consumed by the menu's `finalFocus` override below.
  const pendingRenameRef = useRef(false);

  const primary = primaryRunAction(run);

  // The primary unmounts when the run's status moves on, as after Retry or Resume, and focus it held
  // would drop to the page start. A blur to nowhere (unmount, disable) keeps the mark; a move clears it.
  const triggerRef = useRef<HTMLButtonElement>(null);
  const primaryHeldFocusRef = useRef(false);
  const primaryFocus = {
    onFocus: () => {
      primaryHeldFocusRef.current = true;
    },
    onBlur: (e: React.FocusEvent) => {
      if (e.relatedTarget) primaryHeldFocusRef.current = false;
    },
  };
  const primaryKind = primary?.kind ?? null;
  useEffect(() => {
    if (!primaryHeldFocusRef.current) return;
    primaryHeldFocusRef.current = false;
    if (document.activeElement === null || document.activeElement === document.body) triggerRef.current?.focus();
  }, [primaryKind]);

  function openCancelConfirm() {
    cancelMutation.reset();
    setConfirmOpen(true);
  }

  return (
    <div className="flex shrink-0 items-center gap-2">
      {primary?.kind === "review" && !compact && (
        <Button
          data-testid="run-review-button"
          size="sm"
          {...primaryFocus}
          onClick={() => onSelectNode(primary.target.nodeId)}
        >
          <ClipboardCheck className="size-3.5" data-icon="inline-start" />
          Review {primary.target.label}
        </Button>
      )}
      <Authorized require="canOperate">
        {primary?.kind === "retry" && (
          <Button
            data-testid="run-retry-button"
            size="sm"
            aria-label={compact ? `Retry ${primary.target.label}` : undefined}
            {...primaryFocus}
            disabled={retryMutation.isPending}
            onClick={() => retryMutation.mutate(primary.target.nodeExecId)}
          >
            <RotateCcw className="size-3.5" data-icon="inline-start" />
            {retryMutation.isPending ? "Retrying…" : compact ? "Retry" : `Retry ${primary.target.label}`}
          </Button>
        )}
        {primary?.kind === "resume" && (
          <Button
            data-testid="run-resume-button"
            size="sm"
            {...primaryFocus}
            disabled={resumeMutation.isPending}
            onClick={() => resumeMutation.mutate()}
          >
            <Play className="size-3.5" data-icon="inline-start" />
            Resume
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger
            ref={triggerRef}
            data-testid="run-actions-menu-trigger"
            aria-label="Run actions"
            render={<Button variant="ghost" size="icon-sm" />}
          >
            <MoreHorizontal className="size-4" />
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
                onRename();
              }}
            >
              Rename
            </DropdownMenuItem>
            {canPauseRun(run.status) && (
              <DropdownMenuItem data-testid="run-pause-button" onClick={() => pauseMutation.mutate()}>
                <Pause className="size-3.5" />
                Pause
              </DropdownMenuItem>
            )}
            {canCancelRun(run.status) && (
              <DropdownMenuItem data-testid="run-cancel-button" variant="destructive" onClick={openCancelConfirm}>
                <XCircle className="size-3.5" />
                Cancel run…
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="Cancel this run?"
          description="The run stops and any node still running is abandoned. This can't be undone."
          confirmLabel="Cancel run"
          pendingLabel="Cancelling…"
          cancelLabel="Keep running"
          confirmTestId="run-cancel-confirm-button"
          pending={cancelMutation.isPending}
          error={cancelMutation.isError ? apiErrorMessage(cancelMutation.error, "Failed to cancel run") : null}
          onConfirm={() => cancelMutation.mutate(undefined, { onSuccess: () => setConfirmOpen(false) })}
        />
      </Authorized>
    </div>
  );
}
