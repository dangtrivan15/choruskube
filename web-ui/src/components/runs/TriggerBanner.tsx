import { AlertTriangle, Ban, HelpCircle, Lightbulb, ServerCrash } from "lucide-react";
import type { GateTrigger } from "@/lib/decisions";
import StatusCallout from "@/components/ui/StatusCallout";

/**
 * Renders the "why is this gate open" banner for a `GateTrigger`. Shared by
 * `HumanGatePanel` (legacy `need_human_decision:*` triggers on v23 gates) and
 * `EscalationGatePanel` (Supervisor `escalation.md` categories) — a single
 * implementation means a fix here covers both callers.
 *
 * The `switch` is exhaustive: the `default` branch assigns `trigger` to a
 * `never`-typed local, so adding a new `GateTrigger` kind without a matching
 * `case` above fails `tsc`, not just misrenders at runtime.
 */
export default function TriggerBanner({ trigger }: { trigger: GateTrigger }) {
  switch (trigger.kind) {
    case "approved":
      return null;

    case "review_conflict":
      return (
        <StatusCallout tone="warning" icon={AlertTriangle} title="Review conflict detected">
          <p>
            The reviewer found that its current fix would contradict or reverse an earlier
            review decision. Compare the two below and decide how to proceed.
          </p>
        </StatusCallout>
      );

    case "uncertainty":
      return (
        <StatusCallout tone="info" icon={HelpCircle} title="Reviewer uncertain about fix">
          <p>
            The reviewer found a flaw but was not confident in the correct fix. Review the
            description below and provide direction.
          </p>
        </StatusCallout>
      );

    case "alternative_proposal":
      return (
        <StatusCallout tone="emphasis" icon={Lightbulb} title="Alternative design proposed">
          <p>
            The reviewer believes a fundamentally different approach is better. Compare the
            current spec with the alternative below and decide.
          </p>
        </StatusCallout>
      );

    case "environment":
      return (
        <StatusCallout tone="error" icon={ServerCrash} title="Environment issue">
          <p>
            The agent hit a problem with its environment (e.g. a wedged CI runner or
            unavailable infrastructure) that it could not resolve on its own. Review the
            details below and route the run onward.
          </p>
        </StatusCallout>
      );

    case "blocked_external":
      return (
        <StatusCallout tone="error" icon={Ban} title="Blocked on an external dependency">
          <p>
            The agent is blocked on something outside its control — an external service,
            credential, or approval. Review the details below and route the run onward.
          </p>
        </StatusCallout>
      );

    default: {
      const exhaustiveCheck: never = trigger;
      throw new Error(`Unhandled GateTrigger kind: ${JSON.stringify(exhaustiveCheck)}`);
    }
  }
}
