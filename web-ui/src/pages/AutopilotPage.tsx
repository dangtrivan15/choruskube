import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Bot, AlertTriangle } from "lucide-react";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import RunStatusBadge from "@/components/runs/RunStatusBadge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import EmptyState from "@/components/ui/EmptyState";
import { ListRow } from "@/components/ui/ListRow";
import { ListState, listStatus } from "@/components/ui/ListState";
import { MetaLine } from "@/components/ui/MetaLine";
import { Pill } from "@/components/ui/Pill";
import { RelativeTime } from "@/components/ui/RelativeTime";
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
import { usePageEnter } from "@/hooks/usePageEnter";
import { enterStyle } from "@/lib/motion";
import type { AutopilotTaskRef } from "@/lib/types";
import { ToggleChip } from "@/components/ui/SegmentedControl";
import { SectionHeading } from "@/components/ui/SectionHeading";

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
          <ListRow
            render={<li />}
            // A Story ref has no taskId; its Story id stands in.
            key={`${ref.kind}-${ref.taskId ?? ref.storyId}-${ref.runId}`}
            className="px-2.5 py-1.5 text-sm"
          >
            {/* On the trigger, not the Link, so a ref with no link keeps its truncating width. */}
            <TruncatedText
              className="min-w-0 flex-1 font-medium"
              render={href ? <Link to={href} className="hover:underline" /> : undefined}
            >
              {ref.title}
            </TruncatedText>{" "}
            <RunStatusBadge status={ref.status} />
          </ListRow>
        );
      })}
    </ul>
  );
}

/**
 * The Autopilot control surface: an engage/disengage toggle, the `maxParallel`
 * knob, a manual tick, and the live status. "Why idle" is the trust-critical field —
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
  const pageEnter = usePageEnter(loadStatus !== "loading");
  if (loadStatus !== "ready" || !status) {
    return (
      // The header rises here too: it is the same element once loaded, so it rises once, not again on load.
      <PageShell {...pageEnter}>
        <PageHeader title="Autopilot" enterIndex={0} />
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
    <PageShell {...pageEnter}>
      <PageHeader
        title="Autopilot"
        enterIndex={0}
        meta={
          <MetaLine data-testid="autopilot-meta">
            <span data-testid="autopilot-in-flight">
              {`${status.inFlight} of ${status.maxParallel} slot(s) in use — ${status.slots} free`}
            </span>
            <span data-testid="autopilot-awaiting-human">
              {`${awaitingHuman} awaiting human ${maxAwaitingHuman > 0 ? `of ${maxAwaitingHuman}` : "(no limit)"}`}
            </span>
            {status.consecutiveFailures > 0 && (
              <Pill tone="error" size="compact">{`${status.consecutiveFailures} consecutive failure(s)`}</Pill>
            )}
            {status.lastTickAt && <RelativeTime date={status.lastTickAt} prefix="last tick" />}
          </MetaLine>
        }
      >
        <Button
          data-testid="autopilot-tick"
          variant="outline"
          size="sm"
          onClick={() => tickMut.mutate()}
          disabled={tickMut.isPending}
        >
          {tickMut.isPending ? "Ticking..." : "Run tick now"}
        </Button>
        <ToggleChip
          data-testid="autopilot-toggle"
          aria-label={status.engaged ? "Disengage Autopilot" : "Engage Autopilot"}
          pressed={status.engaged}
          onPressedChange={(pressed) => (pressed ? engageMut.mutate() : disengageMut.mutate())}
          disabled={engageMut.isPending || disengageMut.isPending}
          icon={Bot}
        >
          {status.engaged ? "Engaged" : "Disengaged"}
        </ToggleChip>
      </PageHeader>

      {status.disengagedReason && (
        <div className="motion-enter" style={enterStyle(1)}>
          <StatusCallout
            tone="warning"
            role="alert"
            data-testid="autopilot-disengaged-banner"
            icon={AlertTriangle}
          >
            <span>Autopilot disengaged itself: {status.disengagedReason}</span>
          </StatusCallout>
        </div>
      )}

      {/* What waits on a person leads; what Autopilot does on its own follows. */}
      <section className="motion-enter flex flex-col gap-1.5" style={enterStyle(2)}>
        <SectionHeading as="h2">Needs attention</SectionHeading>
        <TaskRefList
          testId="autopilot-needs-attention"
          refs={status.needsAttention}
          emptyLabel="No failed runs awaiting retry."
        />
      </section>

      <section className="motion-enter flex flex-col gap-1.5" style={enterStyle(3)}>
        <SectionHeading as="h2">Awaiting you</SectionHeading>
        <TaskRefList
          testId="autopilot-awaiting-you"
          refs={status.awaitingYou}
          emptyLabel="Nothing parked on a human right now."
        />
      </section>

      <section className="motion-enter flex flex-col gap-1.5" style={enterStyle(4)}>
        <SectionHeading as="h2">Held — waiting on you</SectionHeading>
        <TaskRefList
          testId="autopilot-held-tasks"
          refs={status.heldTasks}
          emptyLabel="Nothing held by a finished run."
          linkTo="item"
        />
      </section>

      <section className="motion-enter flex flex-col gap-1.5" style={enterStyle(5)}>
        <SectionHeading as="h2">Why idle</SectionHeading>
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

      <section className="motion-enter flex flex-col gap-1.5" style={enterStyle(6)}>
        <SectionHeading as="h2">Next up</SectionHeading>
        <TaskRefList
          testId="autopilot-next-up"
          refs={status.nextUp}
          emptyLabel="Nothing queued to start next."
        />
      </section>

      <section className="motion-enter flex flex-col gap-1.5" style={enterStyle(7)}>
        <SectionHeading as="h2">Configuration</SectionHeading>
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex flex-col gap-1">
            <Label htmlFor="autopilot-max-parallel" variant="muted">Max parallel</Label>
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
            <Label
              htmlFor="autopilot-max-awaiting-human"
              variant="muted"
            >
              Max awaiting human (0 = unlimited)
            </Label>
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
        </div>
      </section>
    </PageShell>
  );
}
