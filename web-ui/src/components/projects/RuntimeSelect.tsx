import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAgentRuntimes } from "@/hooks/useAgentRuntimes";

/** Base UI `Select` items need a non-empty value, so "no choice" is this string and maps back to "". */
const DEFAULT_VALUE = "__default__";

interface RuntimeSelectProps {
  /** The chosen runtime name, or "" for the deployment default. */
  value: string;
  onChange: (runtime: string) => void;
  id?: string;
}

/** Agent-runtime picker for a project: the deployment default, or one catalog runtime by name. */
export default function RuntimeSelect({ value, onChange, id }: RuntimeSelectProps) {
  const { data } = useAgentRuntimes();
  const runtimes = data?.runtimes ?? [];
  const defaultLabel = data ? `Default (${data.defaultRuntime})` : "Default";

  return (
    <Select
      value={value || DEFAULT_VALUE}
      onValueChange={(v) => onChange(v && v !== DEFAULT_VALUE ? v : "")}
    >
      <SelectTrigger id={id} data-testid="runtime-select" aria-label="Agent runtime" className="w-full">
        <SelectValue>{value || defaultLabel}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={DEFAULT_VALUE} data-testid="runtime-option-default">
          {defaultLabel}
        </SelectItem>
        {runtimes.map((r) => (
          <SelectItem key={r.name} value={r.name} data-testid={`runtime-option-${r.name}`}>
            {r.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
