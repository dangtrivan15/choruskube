import { useState } from "react";

/** True once `value` has differed from its mount value, and stays true. */
export function useHasChanged<T>(value: T): boolean {
  const [initial] = useState(value);
  const [seen, setSeen] = useState(false);
  const differs = !Object.is(initial, value);
  if (differs && !seen) setSeen(true);
  return seen || differs;
}
