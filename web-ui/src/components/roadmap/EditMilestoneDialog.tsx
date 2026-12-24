import { useEffect, useState } from "react";
import { useUpdateMilestone } from "@/hooks/useMilestones";
import type { MilestoneResponse } from "@/lib/types";
import TargetDateField from "@/components/roadmap/TargetDateField";
import { Field } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogError,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface Props {
  milestone: MilestoneResponse | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Rename/edit a Milestone. Unlike `EditEpicDialog`'s SoftwareProject re-pointing, a Milestone's
 * project is fixed at create time (`MilestoneUpdateRequest` carries no `softwareProjectId` —
 * see `MilestoneRequest` vs `MilestoneUpdateRequest` in `types.ts`).
 */
export default function EditMilestoneDialog({ milestone, open, onOpenChange }: Props) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [targetDate, setTargetDate] = useState<string | null>(null);

  const updateMilestone = useUpdateMilestone();

  useEffect(() => {
    if (milestone) {
      setName(milestone.name);
      setDescription(milestone.description ?? "");
      setTargetDate(milestone.targetDate);
    }
  }, [milestone]);

  function handleSave() {
    if (!milestone || !name.trim()) return;
    updateMilestone.mutate(
      {
        id: milestone.id,
        body: {
          name: name.trim(),
          description: description.trim() || null,
          targetDate,
        },
      },
      {
        onSuccess: () => onOpenChange(false),
      }
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => {
        onOpenChange(isOpen);
        if (!isOpen) updateMilestone.reset();
      }}
    >
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Edit Milestone</DialogTitle>
        </DialogHeader>

        <DialogBody>
          <Field label="Name" htmlFor="edit-milestone-name" required>
            <Input
              id="edit-milestone-name"
              data-testid="edit-milestone-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>

          <Field label="Description" htmlFor="edit-milestone-description">
            <Textarea
              id="edit-milestone-description"
              data-testid="edit-milestone-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
            />
          </Field>

          <Field label="Target Date" htmlFor="edit-milestone-target-date">
            <TargetDateField
              id="edit-milestone-target-date"
              value={targetDate}
              onChange={setTargetDate}
              testId="edit-milestone-target-date"
            />
          </Field>
        </DialogBody>

        <DialogFooter>
          {updateMilestone.isError && (
            <DialogError>Failed to update milestone.</DialogError>
          )}
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            data-testid="edit-milestone-save"
            onClick={handleSave}
            disabled={!name.trim() || updateMilestone.isPending}
          >
            {updateMilestone.isPending ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
