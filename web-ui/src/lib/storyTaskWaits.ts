import type { StoryTaskDeletion, StoryTaskWaiter } from "@/lib/types";

const KIND: Record<StoryTaskWaiter["type"], string> = { task: "Task", story: "Story", epic: "Epic" };

/** Every outside wait the deletions take with them, in the order the gate lists them. */
export function outsideWaitsOf(deletions: StoryTaskDeletion[] | null | undefined): StoryTaskWaiter[] {
  return (deletions ?? []).flatMap((d) => d.waiting ?? []);
}

/** `Task 'X' in Story 'Y'`, `Story 'X' in Epic 'Y'` or `Epic 'X'`. */
export function describeWaiter(waiter: StoryTaskWaiter): string {
  const item = `${KIND[waiter.type]} '${waiter.title}'`;
  return waiter.parentType && waiter.parentTitle
    ? `${item} in ${KIND[waiter.parentType]} '${waiter.parentTitle}'`
    : item;
}
