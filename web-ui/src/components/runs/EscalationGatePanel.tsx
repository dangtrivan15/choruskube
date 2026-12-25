import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import ArtifactBrowser from "./ArtifactBrowser";
import ArtifactList from "./ArtifactList";
import ReviewHistory from "./ReviewHistory";
import TriggerBanner from "./TriggerBanner";
import { parseEscalationCategory, MAX_GATE_FEEDBACK_LENGTH } from "@/lib/decisions";
import type { EscalationContext, ResolvedArtifactGroup } from "@/lib/types";

export interface EscalationGatePanelProps {
  runId: string;
  /**
   * Why this run was escalated to the Supervisor. `null`/`undefined` when nothing
   * has escalated yet, or when the category/summary front matter was unreadable —
   * either way the picker below must stay usable.
   */
  escalation?: EscalationContext | null;
  /**
   * The Supervisor's resolved required-reading artifacts. `ArtifactResolutionService`
   * synthesises exactly one group for every Supervisor gate — the escalating node's
   * `escalation.md`, flagged `required` — so this is normally that one document, not
   * an arbitrary declared list. Distinct from (and complementary to) the escalator's
   * full `ArtifactBrowser` below: this is "what you must read", that is "everything
   * the escalator produced".
   */
  requiredArtifacts?: ResolvedArtifactGroup[] | null;
  /** The Supervisor's outgoing `route:<label>` options — one per candidate target node. */
  decisionOptions: readonly string[];
  guidance: string;
  onGuidanceChange: (value: string) => void;
  onConfirm: (decision: string) => void;
  isPending: boolean;
  /** Hides the guidance textarea, target picker, and confirm button for read-only viewers. */
  readOnly?: boolean;
}

/** `route:qa_review` → `Qa Review`. Mirrors DecisionButtons' fallback label formatting. */
function targetLabel(option: string): string {
  const raw = option.startsWith("route:") ? option.slice("route:".length) : option;
  return raw
    .split(/[_\s-]/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase())
    .join(" ");
}

/**
 * Renders a Supervisor escalation gate: why the run was escalated (category banner +
 * escalator context/artifacts/review-history) and a target picker to route the run
 * onward. Replaces the normal predecessor-output + one-button-per-option flow that
 * `HumanGatePanel`/`GateCard` use for ordinary gates — the Supervisor has no inbound
 * edges (nothing to show as "previous step output") and can have far more outgoing
 * targets than fit as buttons.
 */
export default function EscalationGatePanel({
  runId,
  escalation,
  requiredArtifacts,
  decisionOptions,
  guidance,
  onGuidanceChange,
  onConfirm,
  isPending,
  readOnly = false,
}: EscalationGatePanelProps) {
  const [selectedTarget, setSelectedTarget] = useState<string | null>(null);
  const trigger = parseEscalationCategory(escalation?.category ?? null);
  // The Root's `items` give the trigger the label; without them it shows the raw `route:<label>`.
  const targetItems = decisionOptions.map((option) => ({ value: option, label: targetLabel(option) }));

  return (
    <div className="space-y-5" data-testid="escalation-gate-panel">
      <TriggerBanner trigger={trigger} />

      <div className="space-y-1 text-sm">
        <p>
          <span className="text-muted-foreground">Escalated by </span>
          <span className="font-semibold">{escalation?.escalatorLabel ?? "Unknown node"}</span>
        </p>
        {escalation?.summary ? (
          <p className="text-muted-foreground">{escalation.summary}</p>
        ) : (
          <p className="italic text-muted-foreground">No summary available.</p>
        )}
      </div>

      {requiredArtifacts != null && requiredArtifacts.length > 0 && (
        <ArtifactList runId={runId} groups={requiredArtifacts} />
      )}

      {escalation?.escalatorExecId && (
        <ArtifactBrowser runId={runId} execId={escalation.escalatorExecId} />
      )}

      <ReviewHistory runId={runId} loopGroup={escalation?.escalatorLoopGroup ?? null} />

      {!readOnly && (
        <>
          <div className="space-y-2">
            <Label htmlFor="escalation-guidance" variant="eyebrow">Guidance</Label>
            <Textarea
              id="escalation-guidance"
              data-testid="escalation-guidance-input"
              placeholder="Explain how the run should proceed..."
              value={guidance}
              onChange={(e) => onGuidanceChange(e.target.value)}
              disabled={isPending}
              maxLength={MAX_GATE_FEEDBACK_LENGTH}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="escalation-target" variant="eyebrow">Route to</Label>
            <Select
              value={selectedTarget}
              items={targetItems}
              onValueChange={(value) => setSelectedTarget(value as string | null)}
            >
              <SelectTrigger
                id="escalation-target"
                data-testid="escalation-target-picker"
                className="w-full"
              >
                <SelectValue placeholder="Choose a target node..." />
              </SelectTrigger>
              <SelectContent>
                {decisionOptions.map((option) => (
                  <SelectItem
                    key={option}
                    value={option}
                    data-testid={`escalation-target-option-${option.slice("route:".length)}`}
                  >
                    {targetLabel(option)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <Button
            data-testid="escalation-confirm-button"
            disabled={isPending || selectedTarget == null}
            onClick={() => {
              if (selectedTarget) onConfirm(selectedTarget);
            }}
            className="w-full"
          >
            Confirm routing
          </Button>
        </>
      )}
    </div>
  );
}
