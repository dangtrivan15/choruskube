import { MoreHorizontal, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export interface ActionsMenuItem {
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
  "data-testid": string;
  destructive?: boolean;
}

interface ActionsMenuProps {
  "aria-label": string;
  /** On the trigger. */
  "data-testid": string;
  items: ActionsMenuItem[];
}

/** The ⋯ menu of an item's secondary actions. */
export function ActionsMenu({ "aria-label": ariaLabel, "data-testid": testId, items }: ActionsMenuProps) {
  // The page filters the items by state and permission, and a menu with nothing in it is not
  // rendered, so a closed ⋯ never hides an empty list.
  if (items.length === 0) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-testid={testId}
        aria-label={ariaLabel}
        render={<Button variant="ghost" size="icon-sm" className="max-md:size-11" />}
      >
        <MoreHorizontal aria-hidden="true" className="size-4" />
      </DropdownMenuTrigger>
      {/* The trigger is an icon, so the anchor's width would wrap a label like "Close as delivered…". */}
      <DropdownMenuContent align="end" className="w-max min-w-40">
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <DropdownMenuItem
              key={item["data-testid"]}
              data-testid={item["data-testid"]}
              variant={item.destructive ? "destructive" : "default"}
              onClick={item.onSelect}
            >
              <Icon aria-hidden="true" className="size-3.5" />
              {item.label}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
