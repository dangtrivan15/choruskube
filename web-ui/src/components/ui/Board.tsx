import type * as React from "react";
import { Link } from "react-router";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { ChevronDown, ChevronRight, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import EmptyState from "@/components/ui/EmptyState";
import { SectionHeading } from "@/components/ui/SectionHeading";
import TruncatedText from "@/components/ui/TruncatedText";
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

export interface BoardCardProps extends Omit<React.ComponentProps<"div">, "ref"> {
  dragId: string;
  dragData: Record<string, unknown>;
  dragDisabled?: boolean;
  /** Receives the card's element beside dnd-kit's own node ref. */
  nodeRef?: (node: HTMLDivElement | null) => void;
  "data-testid": string;
}

// dnd-kit moves a dragged card by inline `transform`, so the lift (a `translate` transition) is off
// while it drags and while drag is disabled; no transform transition belongs on this element.
// `hover-lift` is `relative`, so a dragged card sets its own `relative z-10` to paint above later cards.
export function BoardCard({
  dragId,
  dragData,
  dragDisabled,
  nodeRef,
  className,
  style,
  ...rest
}: BoardCardProps) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: dragId,
    data: dragData,
    disabled: dragDisabled,
  });

  return (
    <Card
      ref={(node) => {
        setNodeRef(node);
        nodeRef?.(node);
      }}
      style={transform ? { ...style, transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` } : style}
      interactive={!isDragging && !dragDisabled}
      className={cn("touch-none select-none", isDragging && "relative z-10 opacity-50", className)}
      {...rest}
      {...listeners}
      {...attributes}
    />
  );
}

export interface BoardCardTitleProps {
  to: string;
  icon: LucideIcon;
  iconClassName?: string;
  "data-testid": string;
  children: React.ReactNode;
}

const stopPropagation = (e: React.SyntheticEvent) => e.stopPropagation();

// The link stops pointerdown so a drag cannot start on it: a drag that starts on the link ends on it,
// and the drop would navigate. Its click must not reach a card's focus handler, and its keydown must
// not reach the card's sensor, which would preventDefault Enter/Space and pick the card up.
export function BoardCardTitle({
  to,
  icon: Icon,
  iconClassName,
  children,
  "data-testid": testId,
}: BoardCardTitleProps) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5">
      <Icon aria-hidden className={cn("size-3.5 shrink-0", iconClassName)} />
      <TruncatedText
        className="min-w-0 font-medium"
        render={
          <Link
            to={to}
            data-testid={testId}
            className="text-sm hover:underline"
            draggable={false}
            onPointerDown={stopPropagation}
            onKeyDown={stopPropagation}
            onClick={stopPropagation}
          />
        }
      >
        {children}
      </TruncatedText>
    </span>
  );
}

export interface BoardCardExpandButtonProps {
  expanded: boolean;
  onToggle: () => void;
  /** What expands, as a plural noun: "stories" or "tasks". */
  noun: string;
  "data-testid": string;
}

export function BoardCardExpandButton({
  expanded,
  onToggle,
  noun,
  "data-testid": testId,
}: BoardCardExpandButtonProps) {
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      data-testid={testId}
      aria-expanded={expanded}
      aria-label={`${expanded ? "Collapse" : "Expand"} ${noun}`}
      className="text-muted-foreground hover:text-foreground"
      onPointerDown={stopPropagation}
      onKeyDown={stopPropagation}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      <Chevron aria-hidden className="size-4" />
    </Button>
  );
}
