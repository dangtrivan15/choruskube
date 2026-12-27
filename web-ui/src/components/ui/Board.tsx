import { useContext, useLayoutEffect } from "react";
import type * as React from "react";
import { Link } from "react-router";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { ChevronDown, ChevronRight, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import EmptyState from "@/components/ui/EmptyState";
import { SectionHeading } from "@/components/ui/SectionHeading";
import { Skeleton } from "@/components/ui/skeleton";
import TruncatedText from "@/components/ui/TruncatedText";
import { BoardStateContext, KEYBOARD_DROP_FOCUS_MS, useBoardStateValue } from "@/hooks/useBoardState";
import { enterStyle } from "@/lib/motion";
import { cn } from "@/lib/utils";

// `BoardSkeleton` lays its bars on this track too, so a board that loads keeps its columns' width.
const BOARD_TRACK = "grid min-h-0 flex-1 auto-cols-[minmax(15rem,1fr)] grid-flow-col gap-x-4 overflow-x-auto";

export interface BoardProps {
  "data-testid": string;
  onDragEnd: (event: DragEndEvent) => void;
  /** Stagger position of the page enter: the board rises as one unit, never column by column. */
  enterIndex?: number;
  /** The board's `BoardColumn`s. */
  children: React.ReactNode;
}

export function Board({ "data-testid": testId, onDragEnd, enterIndex, children }: BoardProps) {
  const boardState = useBoardStateValue();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    // The library default is smooth; this sensor only runs from the keyboard, and a keyboard action
    // never animates.
    useSensor(KeyboardSensor, { scrollBehavior: "auto" }),
  );

  function handleDragEnd(event: DragEndEvent) {
    if (event.over && event.activatorEvent instanceof KeyboardEvent) {
      boardState.pendingFocus.current = {
        id: String(event.active.id),
        until: Date.now() + KEYBOARD_DROP_FOCUS_MS,
      };
    }
    onDragEnd(event);
  }

  return (
    <BoardStateContext.Provider value={boardState}>
      <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
        <div
          data-testid={testId}
          data-slot="board"
          className={cn(BOARD_TRACK, "grid-rows-[auto_minmax(min-content,1fr)]", enterIndex !== undefined && "motion-enter")}
          style={enterIndex === undefined ? undefined : enterStyle(enterIndex)}
        >
          {children}
        </div>
      </DndContext>
    </BoardStateContext.Provider>
  );
}

/** A loading `Board`: one bar per column. */
export function BoardSkeleton({ columns }: { columns: number }) {
  return (
    <div data-slot="board-skeleton" className={BOARD_TRACK}>
      {Array.from({ length: columns }, (_, i) => (
        <Skeleton key={i} className="h-full" />
      ))}
    </div>
  );
}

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
  /** The column holds more than it has loaded; the foot offers to load the next `count`. */
  more?: { count: number; loading: boolean; onShow: () => void };
  children?: React.ReactNode;
}

export function BoardColumn({ id, title, count, caption, disabled, emptyTitle, more, children }: BoardColumnProps) {
  const { setNodeRef, isOver } = useDroppable({ id, disabled });

  return (
    <div
      ref={setNodeRef}
      data-testid={`board-column-${id}`}
      className={cn(
        "row-span-2 grid min-w-0 grid-rows-subgrid gap-3 rounded-lg bg-muted/20 p-3",
        isOver && "bg-muted/50 ring-2 ring-inset ring-ring",
      )}
    >
      <div data-slot="board-column-header" className="flex min-w-0 flex-col gap-0.5 px-1">
        <div className="flex items-baseline justify-between gap-2">
          <SectionHeading as="h2">{title}</SectionHeading>
          <span data-testid={`board-column-count-${id}`} className="text-xs text-muted-foreground">
            {count}
          </span>
        </div>
        {caption && (
          <p data-testid={`board-column-${id}-caption`} className="text-xs text-muted-foreground">
            {caption}
          </p>
        )}
      </div>

      {/* `min-w-0`: as a grid item its min-content would size the column's track, so a long card
          title would widen the cards past the column instead of truncating. */}
      <div data-slot="board-column-cards" className="flex min-h-0 min-w-0 flex-col gap-2">
        {children}
        {count === 0 && (
          <EmptyState variant="compact" data-testid={`board-column-empty-${id}`} title={emptyTitle} />
        )}
        {more && (
          <Button
            variant="ghost"
            size="sm"
            data-testid={`board-column-more-${id}`}
            aria-label={`Show ${more.count} more in ${title}`}
            disabled={more.loading}
            onClick={more.onShow}
          >
            Show {more.count} more
          </Button>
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
  const { attributes, listeners, node, setNodeRef, setActivatorNodeRef, transform, isDragging } = useDraggable({
    id: dragId,
    data: dragData,
    disabled: dragDisabled,
  });
  const pendingFocus = useContext(BoardStateContext)?.pendingFocus;

  // Only a keyboard drop refocuses: a removed element fires no blur that would tell a move from a
  // click elsewhere. The pending focus is not cleared here, so a rollback's remount refocuses too.
  useLayoutEffect(() => {
    const pending = pendingFocus?.current;
    if (!pending || pending.id !== dragId || Date.now() > pending.until) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    node.current?.focus();
  }, [pendingFocus, dragId, node]);

  return (
    <Card
      ref={(node) => {
        setNodeRef(node);
        // The keyboard sensor then starts only on a key pressed on the card itself, so Enter or
        // Space on a control inside it keeps that control's own action.
        setActivatorNodeRef(node);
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
// and the drop would navigate. Its click must not reach a card's focus handler.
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
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      <Chevron aria-hidden className="size-4" />
    </Button>
  );
}
