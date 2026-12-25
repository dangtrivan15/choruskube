import type { ReactNode } from "react";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface TruncatedTextProps extends Omit<React.ComponentPropsWithoutRef<"span">, "children"> {
  children: React.ReactNode;
  as?: React.ElementType;
  /** The trigger's own host element — e.g. a router `Link` — merged with the computed trigger props. Ignores `as` when set. */
  render?: React.ReactElement;
  /** Tooltip content override; defaults to `children`. */
  tooltip?: ReactNode;
  /** 2 wraps to two lines before it clips; the default is one clipped line. */
  lines?: 1 | 2;
}

export default function TruncatedText({
  children,
  as: As = "span",
  className,
  render,
  tooltip,
  lines = 1,
  ...rest
}: TruncatedTextProps) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={render ?? <As />}
        className={cn(lines === 2 ? "line-clamp-2 break-words" : "block truncate", className)}
        {...rest}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{tooltip ?? children}</TooltipContent>
    </Tooltip>
  );
}
