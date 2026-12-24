import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { formatDistanceToNow } from "date-fns";
import { Toggle } from "@base-ui/react/toggle";
import { Bot, AlertTriangle } from "lucide-react";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import { Card, CardHeader, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import EmptyState from "@/components/ui/EmptyState";
import { ListState, listStatus } from "@/components/ui/ListState";
import StatusCallout from "@/components/ui/StatusCallout";
import TruncatedText from "@/components/ui/TruncatedText";
import {
  useAutopilot,
  useUpdateAutopilot,
  useEngageAutopilot,
  useDisengageAutopilot,
  useTickAutopilot,
  useAutopilotSubscription,
} from "@/hooks/useAutopilot";
import type { AutopilotTaskRef } from "@/lib/types";
import { cn } from "@/lib/utils";

interface TaskRefListProps {
  testId: string;
  refs: AutopilotTaskRef[];
  emptyLabel: string;
  /**
   * Held refs link to their work item — the Task, or the Story — not to the run they name:
   * that run is already finished, and the control that clears the hold lives on the work item.
   */
  linkTo?: "run" | "item";
}

/**
 * Where a Task or Story ref leads. The Story route needs the Epic, so a Story ref whose
 * Epic is unknown falls back to its run, and to no link at all without one.
 */
function refHref(ref: AutopilotTaskRef, linkTo: "run" | "item"): string | null {
  if (linkTo === "run" && ref.runId) return `/runs/${ref.runId}`;
  if (ref.kind === "story") {
    if (ref.epicId && ref.storyId) return `/roadmap/epics/${ref.epicId}/stories/${ref.storyId}`;
    return ref.runId ? `/runs/${ref.runId}` : null;
  }
  return ref.taskId ? `/tasks/${ref.taskId}` : null;
}

/** Shared renderer for the four `AutopilotTaskRef` lists (nextUp / awaitingYou / held / needsAttention).
 *  Links to the run when one exists (work already started), else to the Task or Story itself. */
function TaskRefList({ testId, refs, emptyLabel, linkTo = "run" }: TaskRefListProps) {
  if (refs.length === 0) {
    return <EmptyState variant="inline" data-testid={testId} title={emptyLabel} />;
  }
  return (
    <ul data-testid={testId} className="flex flex-col gap-1.5">
      {refs.map((ref) => {
        const href = refHref(ref, linkTo);
        return (
          <li
            // A Story ref has no taskId; its Story id stands in.
            key={`${ref.kind}-${ref.taskId ?? ref.storyId}-${ref.runId}`}
            className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5 text-sm"
          >
            <TruncatedText
              className="min-w-0 flex-1 font-medium"
              render={href ? <Link to={href} className="hover:underline" /> : undefined}
            >
              {ref.title}
            </TruncatedText>
            <Badge variant="outline" className="shrink-0">
              {ref.status}
            </Badge>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The Autopilot control surface: an engage/disengage toggle, the `maxParallel`
 * knob, a manual tick, and the live status panel. "Why idle" is the trust-critical field —
 * an unattended dispatcher that has stopped for a structural reason (no ready Tasks, at
 * capacity, disengaged) must read differently from one that has silently died.
 */
export default function AutopilotPage() {
  const { data: status, isLoading, isError, refetch } = useAutopilot();
  const updateMut = useUpdateAutopilot();
  const engageMut = useEngageAutopilot();
  const disengageMut = useDisengageAutopilot();
  const tickMut = useTickAutopilot();
  useAutopilotSubscription();

  // Local echo of maxParallel so the field is editable without re-rendering on every
  // keystroke against the query cache. Only re-synced from the server value while the
  // input isn't focused, so a live STOMP update (or the 15s poll) can't clobber an
  // in-progress edit.
  const [maxParallelInput, setMaxParallelInput] = useState("1");
  const inputFocused = useRef(false);

  useEffect(() => {
    if (status && !inputFocused.current) {
      setMaxParallelInput(String(status.maxParallel));
    }
  }, [status]);

  function commitMaxParallel() {
    const parsed = Number.parseInt(maxParallelInput, 10);
    if (!status || !Number.isInteger(parsed) || parsed < 1) {
      setMaxParallelInput(String(status?.maxParallel ?? 1));
      return;
    }
    if (parsed !== status.maxParallel) {
      updateMut.mutate({ maxParallel: parsed });
    }
  }

  // A second, independent ceiling — its own local echo, its own focus ref, and its own resync
  // effect. Sharing maxParallel's ref would gate resync of BOTH fields on whichever one happens
  // to be focused, so a human editing one field would freeze the other's live updates too.
  const [maxAwaitingHumanInput, setMaxAwaitingHumanInput] = useState("0");
  const maxAwaitingHumanFocused = useRef(false);

  useEffect(() => {
    if (status && !maxAwaitingHumanFocused.current) {
      setMaxAwaitingHumanInput(String(status.maxAwaitingHuman ?? 0));
    }
  }, [status]);

  function commitMaxAwaitingHuman() {
    const parsed = Number.parseInt(maxAwaitingHumanInput, 10);
    const current = status?.maxAwaitingHuman ?? 0;
    if (!status || !Number.isInteger(parsed) || parsed < 0) {
      setMaxAwaitingHumanInput(String(current));
      return;
    }
    if (parsed !== current) {
      updateMut.mutate({ maxAwaitingHuman: parsed });
    }
  }

  const loadStatus = listStatus({ isLoading, isError, data: status }, false);
  if (loadStatus !== "ready" || !status) {
    return (
      <PageShell>
        <PageHeader title="Autopilot" />
        <ListState
          status={loadStatus === "loading" ? "loading" : "error"}
          error="Failed to load Autopilot status."
          onRetry={() => refetch()}
          loading={
            <>
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-64 w-full" />
            </>
          }
        />
      </PageShell>
    );
  }

  // Defaulted rather than assumed present: an older API pod during a rolling deploy omits both
  // fields, and `AutopilotStatus` marks them optional for exactly that reason.
  const awaitingHuman = status.awaitingHuman ?? 0;
  const maxAwaitingHuman = status.maxAwaitingHuman ?? 0;

  return (
    <PageShell>
      <PageHeader title="Autopilot">
        <Toggle
          data-testid="autopilot-toggle"
          aria-label={status.engaged ? "Disengage Autopilot" : "Engage Autopilot"}
          pressed={status.engaged}
          onPressedChange={(pressed) => (pressed ? engageMut.mutate() : disengageMut.mutate())}
          disabled={engageMut.isPending || disengageMut.isPending}
          className={cn(
            "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-sm font-medium text-muted-foreground pressable outline-none select-none hover:bg-muted hover:text-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring",
            "data-[pressed]:border-transparent data-[pressed]:bg-primary data-[pressed]:text-primary-foreground"
          )}
        >
          <Bot className="size-4" />
          {status.engaged ? "Engaged" : "Disengaged"}
        </Toggle>
      </PageHeader>

      {status.disengagedReason && (
        <StatusCallout
          tone="warning"
          role="alert"
          data-testid="autopilot-disengaged-banner"
          icon={AlertTriangle}
        >
          <span>Autopilot disengaged itself: {status.disengagedReason}</span>
        </StatusCallout>
      )}

      <Card>
        <CardHeader className="text-sm font-medium">Configuration</CardHeader>
        <CardContent className="flex flex-wrap items-end gap-4">
          <div className="flex flex-col gap-1">
            <label htmlFor="autopilot-max-parallel" className="text-xs text-muted-foreground">
              Max parallel
            </label>
            <Input
              id="autopilot-max-parallel"
              data-testid="autopilot-max-parallel"
              type="number"
              min={1}
              className="w-24"
              value={maxParallelInput}
              onChange={(e) => setMaxParallelInput(e.target.value)}
              onFocus={() => {
                inputFocused.current = true;
              }}
              onBlur={() => {
                inputFocused.current = false;
                commitMaxParallel();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.currentTarget.blur();
                }
              }}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="autopilot-max-awaiting-human" className="text-xs text-muted-foreground">
              Max awaiting human (0 = unlimited)
            </label>
            <Input
              id="autopilot-max-awaiting-human"
              data-testid="autopilot-max-awaiting-human"
              type="number"
              min={0}
              className="w-24"
              value={maxAwaitingHumanInput}
              onChange={(e) => setMaxAwaitingHumanInput(e.target.value)}
              onFocus={() => {
                maxAwaitingHumanFocused.current = true;
              }}
              onBlur={() => {
                maxAwaitingHumanFocused.current = false;
                commitMaxAwaitingHuman();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.currentTarget.blur();
                }
              }}
            />
          </div>
          <Button
            data-testid="autopilot-tick"
            variant="outline"
            onClick={() => tickMut.mutate()}
            disabled={tickMut.isPending}
          >
            {tickMut.isPending ? "Ticking..." : "Run tick now"}
          </Button>
          {status.lastTickAt && (
            <p className="text-xs text-muted-foreground">
              Last tick {formatDistanceToNow(new Date(status.lastTickAt), { addSuffix: true })}
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="text-sm font-medium">Status</CardHeader>
        <CardContent className="flex flex-col gap-5">
          <div data-testid="autopilot-in-flight" className="flex items-center gap-2 text-sm">
            <span className="font-medium">{status.inFlight}</span>
            <span className="text-muted-foreground">
              of {status.maxParallel} slot(s) in use — {status.slots} free
            </span>
            {status.consecutiveFailures > 0 && (
              <Badge variant="destructive">{status.consecutiveFailures} consecutive failure(s)</Badge>
            )}
          </div>

          <div data-testid="autopilot-awaiting-human" className="flex items-center gap-2 text-sm">
            <span className="font-medium">{awaitingHuman}</span>
            <span className="text-muted-foreground">
              awaiting human {maxAwaitingHuman > 0 ? `of ${maxAwaitingHuman}` : "(no limit)"}
            </span>
          </div>

          <section className="flex flex-col gap-1.5">
            <h2 className="text-xs font-semibold uppercase text-muted-foreground">Next up</h2>
            <TaskRefList
              testId="autopilot-next-up"
              refs={status.nextUp}
              emptyLabel="Nothing queued to start next."
            />
          </section>

          <section className="flex flex-col gap-1.5">
            <h2 className="text-xs font-semibold uppercase text-muted-foreground">Why idle</h2>
            {status.whyIdle.length === 0 ? (
              <p data-testid="autopilot-why-idle" className="text-sm text-muted-foreground">
                Not idle — actively working.
              </p>
            ) : (
              <ul data-testid="autopilot-why-idle" className="flex flex-col gap-1 text-sm text-muted-foreground">
                {status.whyIdle.map((reason, i) => (
                  <li key={i}>{reason}</li>
                ))}
              </ul>
            )}
          </section>

          <section className="flex flex-col gap-1.5">
            <h2 className="text-xs font-semibold uppercase text-muted-foreground">Awaiting you</h2>
            <TaskRefList
              testId="autopilot-awaiting-you"
              refs={status.awaitingYou}
              emptyLabel="Nothing parked on a human right now."
            />
          </section>

          <section className="flex flex-col gap-1.5">
            <h2 className="text-xs font-semibold uppercase text-muted-foreground">Held — waiting on you</h2>
            <TaskRefList
              testId="autopilot-held-tasks"
              refs={status.heldTasks}
              emptyLabel="Nothing held by a finished run."
              linkTo="item"
            />
          </section>

          <section className="flex flex-col gap-1.5">
            <h2 className="text-xs font-semibold uppercase text-muted-foreground">Needs attention</h2>
            <TaskRefList
              testId="autopilot-needs-attention"
              refs={status.needsAttention}
              emptyLabel="No failed runs awaiting retry."
            />
          </section>
        </CardContent>
      </Card>
    </PageShell>
  );
}
