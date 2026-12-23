import { useState } from "react";
import { outsideWaitsOf } from "@/lib/storyTaskWaits";
import type { StoryTaskDeletion } from "@/lib/types";

/**
 * Routes a gate decision through the outside-waits confirmation. An approval that deletes Tasks
 * other work waits on opens the dialog first; every approval of a plan gate sends the waits it
 * showed, since the server keeps a Task whose wait the approval did not confirm.
 */
export function useOutsideWaitConfirmation(
  deletions: StoryTaskDeletion[] | null | undefined,
  submit: (decision: string, confirmedWaits: string[] | undefined) => void
) {
  const [open, setOpen] = useState(false);
  const waits = outsideWaitsOf(deletions);
  const confirmedWaits = deletions == null ? undefined : waits.map((w) => w.dependencyId);

  function decide(decision: string) {
    if (decision !== "approved") {
      submit(decision, undefined);
    } else if (waits.length > 0) {
      setOpen(true);
    } else {
      submit(decision, confirmedWaits);
    }
  }

  return {
    decide,
    dialog: {
      open,
      onOpenChange: setOpen,
      deletions,
      onConfirm: () => {
        setOpen(false);
        submit("approved", confirmedWaits);
      },
    },
  };
}
