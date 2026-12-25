import { SegmentedControl } from "@/components/ui/SegmentedControl";

const PERIODS = [
  { value: "24h", label: "24 hours", title: "Last 24 hours" },
  { value: "7d", label: "7 days", title: "Last 7 days" },
  { value: "30d", label: "30 days", title: "Last 30 days" },
  { value: "90d", label: "90 days", title: "Last 90 days" },
];

interface PeriodSelectorProps {
  value: string;
  onChange: (period: string) => void;
}

export default function PeriodSelector({ value, onChange }: PeriodSelectorProps) {
  return (
    <SegmentedControl
      aria-label="Time period"
      value={value}
      onValueChange={onChange}
      options={PERIODS}
    />
  );
}
