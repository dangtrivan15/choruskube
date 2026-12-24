import { Card } from "@/components/ui/card";
import StatusDot from "@/components/ui/StatusDot";

interface PlatformManagedCredentialPanelProps {
  badgeLabel: string;
  hintPrefix: string;
  hint: string;
  rotationHelp: string;
  testId?: string;
}

export default function PlatformManagedCredentialPanel({
  badgeLabel,
  hintPrefix,
  hint,
  rotationHelp,
  testId,
}: PlatformManagedCredentialPanelProps) {
  return (
    <div className="space-y-3" data-testid={testId}>
      <Card className="flex items-center gap-3 p-3">
        <StatusDot tone="success" />
        <span className="text-sm font-medium">{badgeLabel}</span>
        <span className="font-mono text-sm text-muted-foreground">
          {hintPrefix}****{hint}
        </span>
      </Card>
      <p className="text-muted-foreground text-sm">{rotationHelp}</p>
    </div>
  );
}
