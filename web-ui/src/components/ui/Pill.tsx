import type { LucideIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { PILL_TONE_CLASSES, type PillTone } from "@/lib/pillTones";
import { cn } from "@/lib/utils";

export interface PillProps {
  tone: PillTone;
  size?: "default" | "compact";
  icon?: LucideIcon;
  dot?: boolean;
  title?: string;
  className?: string;
  "data-testid"?: string;
  children: React.ReactNode;
}

const DOT_CLASSES =
  "before:inline-block before:size-1.5 before:shrink-0 before:rounded-full before:content-['']";

/** A tinted pill: the tone colours the tint, the dot and the icon; the words stay `text-foreground`. */
export function Pill({
  tone,
  size = "default",
  icon: Icon,
  dot = false,
  title,
  className,
  "data-testid": dataTestId,
  children,
}: PillProps) {
  const t = PILL_TONE_CLASSES[tone];
  return (
    <Badge
      size={size}
      title={title}
      data-testid={dataTestId}
      className={cn(t.tint, dot && DOT_CLASSES, dot && t.dot, className)}
    >
      {Icon && <Icon aria-hidden className={t.mark} />}
      {children}
    </Badge>
  );
}
