import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { describeWaiter } from "@/lib/storyTaskWaits";
import type { StoryTaskDeletion } from "@/lib/types";

export interface OutsideWaitsConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  deletions: StoryTaskDeletion[] | null | undefined;
  onConfirm: () => void;
  testIdPrefix?: string;
}

/**
 * Asks before an approval deletes Tasks that work outside the Story waits on: the edges go with
 * the Tasks, so that work stops waiting and may start before what it waited for exists.
 */
export default function OutsideWaitsConfirmDialog({
  open,
  onOpenChange,
  deletions,
  onConfirm,
  testIdPrefix = "gate",
}: OutsideWaitsConfirmDialogProps) {
  const waited = (deletions ?? []).filter((d) => (d.waiting ?? []).length > 0);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" data-testid={`${testIdPrefix}-outside-waits-dialog`}>
        <DialogHeader>
          <DialogTitle>Delete Tasks that other work waits on?</DialogTitle>
          <DialogDescription>
            Approving deletes {waited.length} {waited.length === 1 ? "Task" : "Tasks"} that work outside this
            Story waits on. The dependencies go with {waited.length === 1 ? "it" : "them"}, so the work below
            stops waiting and can start without {waited.length === 1 ? "it" : "them"}.
          </DialogDescription>
        </DialogHeader>
        <ul className="space-y-2 text-sm">
          {waited.map((d) => (
            <li key={d.taskId}>
              <span className="font-medium">{d.title}</span>
              <ul className="list-disc pl-5 text-muted-foreground">
                {(d.waiting ?? []).map((w) => (
                  <li key={w.dependencyId}>{describeWaiter(w)}</li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button data-testid={`${testIdPrefix}-outside-waits-confirm`} onClick={onConfirm}>
            Approve and delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
