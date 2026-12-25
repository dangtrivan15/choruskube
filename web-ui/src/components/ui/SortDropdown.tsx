import { ArrowUpDown } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select";
import type { SortParam } from "@/lib/types";

interface SortOption {
  label: string;
  field: string;
  direction: "asc" | "desc";
}

interface SortDropdownProps {
  options: SortOption[];
  currentSort: SortParam | null;
  onSort: (sort: SortParam | null) => void;
}

function sortKey(sort: SortParam): string {
  return `${sort.field},${sort.direction}`;
}

export default function SortDropdown({
  options,
  currentSort,
  onSort,
}: SortDropdownProps) {
  const value = currentSort ? sortKey(currentSort) : "default";
  // The Root's `items` give the trigger its label; without them it shows the raw value ("name,asc").
  const items = [
    { value: "default", label: "Default sort" },
    ...options.map((opt) => ({ value: sortKey(opt), label: opt.label })),
  ];

  function handleChange(val: string | null) {
    if (!val || val === "default") {
      onSort(null);
      return;
    }
    const [field, direction] = val.split(",");
    onSort({ field, direction: direction as "asc" | "desc" });
  }

  return (
    <Select value={value} onValueChange={handleChange} items={items}>
      {/* The trigger's text is the chosen order, not what it does, and a toolbar may hold a second
          Select beside it, so it carries its own name and test id. */}
      <SelectTrigger data-testid="sort-dropdown" aria-label="Sort" className="w-auto gap-1.5">
        <ArrowUpDown className="size-3.5" />
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
