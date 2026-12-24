import type * as React from "react";
import { useDroppable } from "@dnd-kit/core";
import EmptyState from "@/components/ui/EmptyState";
import { SectionHeading } from "@/components/ui/SectionHeading";
import { cn } from "@/lib/utils";

export interface BoardColumnProps {
  /** The droppable id; it names `board-column-${id}`, `-count-${id}`, `-empty-${id}` and `-${id}-caption`. */
  id: string;
  title: string;
  count: number;
  caption?: string;
  /** The column takes no drops. */
  disabled?: boolean;
  /** Shown as a compact empty state when `count` is 0. */
  emptyTitle: string;
  children?: React.ReactNode;
}

export function BoardColumn({ id, title, count, caption, disabled, emptyTitle, children }: BoardColumnProps) {
  const { setNodeRef, isOver } = useDroppable({ id, disabled });

  return (
    <div
      ref={setNodeRef}
      data-testid={`board-column-${id}`}
      className={cn(
        "flex min-w-0 flex-1 flex-col gap-3 rounded-lg bg-muted/20 p-3 transition-colors",
        isOver && "bg-muted/50 ring-2 ring-inset ring-ring",
      )}
    >
      <div className="flex items-center justify-between px-1">
        <div>
          <SectionHeading as="h3">{title}</SectionHeading>
          {caption && (
            <p data-testid={`board-column-${id}-caption`} className="text-xs text-muted-foreground">
              {caption}
            </p>
          )}
        </div>
        <span data-testid={`board-column-count-${id}`} className="text-xs text-muted-foreground">
          {count}
        </span>
      </div>

      <div className="flex flex-col gap-2">
        {children}
        {count === 0 && (
          <EmptyState variant="compact" data-testid={`board-column-empty-${id}`} title={emptyTitle} />
        )}
      </div>
    </div>
  );
}
