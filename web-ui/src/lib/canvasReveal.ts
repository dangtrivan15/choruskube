import { PAD, type Rect, type Viewport } from "@/lib/dagViewport";

/** A focus this soon after a press is the click's own, and the click places its item itself. */
export const CLICK_FOCUS_WINDOW_MS = 1000;

/**
 * A strip pinned along one edge of the pane, `cover` flow px deep from flow 0, while the pan along
 * that axis is below `pinAt`. At `pinAt` or more it sits at its own place, before every item.
 */
export interface PinnedStrip {
  cover: number;
  pinAt: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** The lowest pan along one axis that keeps an item starting at flow `start` PAD clear of the pane's edge and of `strip`. */
export function lowestClearPan(start: number, zoom: number, strip: PinnedStrip | null = null): number {
  if (!strip) return PAD - start * zoom;
  const pinnedLow = (strip.cover - start) * zoom + PAD;
  return pinnedLow < strip.pinAt ? pinnedLow : Math.max(strip.pinAt, PAD - start * zoom);
}

export interface RevealInput {
  viewport: Viewport;
  /** Pane size, in CSS px. */
  width: number;
  height: number;
  /** Px the floating panel covers on the right. */
  insetRight: number;
  /** The focused item's box, in flow coordinates. */
  item: Rect;
  /** A strip pinned along the pane's left edge. */
  left?: PinnedStrip | null;
  /** The item is part of the left strip, so its left edge never leaves the pane; only its right edge can need a move. */
  onLeftStrip?: boolean;
  /** A strip pinned along the pane's top edge. */
  top?: PinnedStrip | null;
  /** Px covered along the pane's bottom, above which PAD is kept. */
  insetBottom?: number;
}

/**
 * The smallest pan, at the current zoom, that brings a focused item fully into the clear area: PAD
 * inside the pane and left of the panel, and clear of any pinned strip or covered bottom. An item
 * wider or taller than that area keeps its start in view. `null` when it is already there.
 */
export function revealViewport({
  viewport,
  width,
  height,
  insetRight,
  item,
  left = null,
  onLeftStrip = false,
  top = null,
  insetBottom = 0,
}: RevealInput): Viewport | null {
  const { zoom } = viewport;
  const highX = width - insetRight - PAD - (item.x + item.w) * zoom;
  const lowX = onLeftStrip ? -Infinity : lowestClearPan(item.x, zoom, left);
  const x = lowX > highX ? lowX : clamp(viewport.x, lowX, highX);
  const lowY = lowestClearPan(item.y, zoom, top);
  const highY = height - (insetBottom + PAD) - (item.y + item.h) * zoom;
  const y = lowY > highY ? lowY : clamp(viewport.y, lowY, highY);
  if (x === viewport.x && y === viewport.y) return null;
  return { x, y, zoom };
}
