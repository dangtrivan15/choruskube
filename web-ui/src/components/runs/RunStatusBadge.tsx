import { Pause } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { statusBadgeClass } from "@/lib/statusColors";
import { cn } from "@/lib/utils";

export default function RunStatusBadge({
  status,
  className,
  "data-testid": testId,
}: {
  status: string;
  className?: string;
  "data-testid"?: string;
}) {
  // line-through is a text-decoration concern, not a color concern
  const classes = cn(statusBadgeClass(status), status === "cancelled" && "line-through", className);
  return (
    <Badge variant="outline" className={classes} data-testid={testId}>
      {/* paused shares neutral's colour, so the glyph and its word tell it from pending */}
      {status === "paused" && <Pause aria-hidden="true" data-icon="inline-start" />}
      <span>{status.replace(/_/g, " ")}</span>
    </Badge>
  );
}
