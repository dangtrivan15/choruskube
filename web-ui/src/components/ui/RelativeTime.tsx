import { format, formatDistance } from "date-fns";
import { useNow } from "@/hooks/useNow";

export interface RelativeTimeProps {
  date: string | number | Date;
  /** "5 minutes ago" when true (the default), "5 minutes" when false. */
  addSuffix?: boolean;
  /** Read before the distance as one text node: "started 5 minutes ago". */
  prefix?: string;
  className?: string;
  "data-testid"?: string;
}

/** A distance from now that ticks on the shared clock and carries its absolute time. */
export function RelativeTime({ date, addSuffix = true, prefix, className, "data-testid": testId }: RelativeTimeProps) {
  const now = useNow();
  const d = new Date(date);
  // A date a little ahead of this clock (skew) reads "less than a minute", never "in …".
  const distance = formatDistance(d, Math.max(now, d.getTime()), { addSuffix });
  return (
    <time
      dateTime={typeof date === "string" ? date : d.toISOString()}
      title={format(d, "MMM d, HH:mm:ss")}
      className={className}
      data-testid={testId}
    >
      {prefix ? `${prefix} ${distance}` : distance}
    </time>
  );
}
