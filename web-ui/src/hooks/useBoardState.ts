import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type * as React from "react";

/** How long after a keyboard drop the dropped card may take focus back when it remounts. */
export const KEYBOARD_DROP_FOCUS_MS = 3000;

/**
 * State a board keeps for its cards, because a card that changes lanes remounts in another column
 * and loses its own.
 */
export interface BoardState {
  expanded: ReadonlyMap<string, boolean>;
  setExpanded: (id: string, open: boolean) => void;
  /** The card a keyboard drop moved, refocused when it remounts before `until`. */
  pendingFocus: React.RefObject<{ id: string; until: number } | null>;
}

export const BoardStateContext = createContext<BoardState | null>(null);

/** The value `Board` provides. */
export function useBoardStateValue(): BoardState {
  const [expanded, setExpandedMap] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const pendingFocus = useRef<{ id: string; until: number } | null>(null);

  const setExpanded = useCallback((id: string, open: boolean) => {
    setExpandedMap((prev) => {
      if (prev.get(id) === open) return prev;
      const next = new Map(prev);
      next.set(id, open);
      return next;
    });
  }, []);

  return useMemo(() => ({ expanded, setExpanded, pendingFocus }), [expanded, setExpanded]);
}

/**
 * A board card's expansion. Inside a `Board` it lives on the board, keyed by `id`, so it survives
 * the card's remount in another lane; outside one it is the card's own state.
 */
export function useBoardCardExpanded(
  id: string,
  initial = false,
): [expanded: boolean, setExpanded: (open: boolean) => void] {
  const board = useContext(BoardStateContext);
  // Read at mount only, so a URL that later names this card does not expand it with no click.
  // Inside a Board this is never set again; it stays the value at mount.
  const [local, setLocal] = useState(initial);
  const choice = board?.expanded.get(id);
  const setChoice = board?.setExpanded;

  // Recorded so the card stays open when it remounts in a lane where `initial` is false.
  useEffect(() => {
    if (setChoice && local && choice === undefined) setChoice(id, true);
  }, [setChoice, local, choice, id]);

  const setExpanded = useCallback(
    (open: boolean) => (setChoice ? setChoice(id, open) : setLocal(open)),
    [setChoice, id],
  );

  return [setChoice ? (choice ?? local) : local, setExpanded];
}
