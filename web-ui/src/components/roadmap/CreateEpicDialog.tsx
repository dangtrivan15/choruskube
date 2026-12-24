import { useState } from "react";
import { useCreateEpic } from "@/hooks/useEpics";
import { useAssignEpicMilestone } from "@/hooks/useMilestones";
import SoftwareProjectSelect from "@/components/software-projects/SoftwareProjectSelect";
import PrioritySelect from "@/components/roadmap/PrioritySelect";
import MilestoneSelect from "@/components/roadmap/MilestoneSelect";
import { Field } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { Priority } from "@/lib/types";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogError,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Create-Epic dialog. The user picks a single SoftwareProject (a git repo
 * or a user-created repo group) — auto-groups are filtered out by
 * {@link SoftwareProjectSelect}. Multi-repo Epics are not expressed as a
 * list of repo ids; if the user wants two repos, they create (or pick) a
 * RepoGroup that bundles them.
 */
export default function CreateEpicDialog({ open, onOpenChange }: Props) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [motivation, setMotivation] = useState("");
  const [softwareProjectId, setSoftwareProjectId] = useState<string>("");
  // Defaults to "medium" — the same fallback the backend applies when priority
  // is omitted, made explicit here so the picker always shows a concrete value.
  const [priority, setPriority] = useState<Priority>("medium");
  // "" = no Milestone chosen. Unlike priority, this can't ride the create POST — EpicRequest
  // carries no milestoneId field (assignment is a dedicated PATCH) — so a chosen
  // Milestone is applied as a second mutation right after the Epic is created.
  const [milestoneId, setMilestoneId] = useState<string | null>(null);

  const createEpic = useCreateEpic();
  const assignMilestone = useAssignEpicMilestone();

  function handleSoftwareProjectChange(id: string) {
    setSoftwareProjectId(id);
    // A Milestone must belong to the same project as the Epic — clear a
    // stale selection from a previously-chosen project rather than let it silently PATCH
    // a mismatched milestoneId after create.
    setMilestoneId(null);
  }

  function handleCreate() {
    if (!title.trim() || !description.trim() || !softwareProjectId) return;
    createEpic.mutate(
      {
        title: title.trim(),
        description: description.trim(),
        motivation: motivation.trim() || null,
        softwareProjectId,
        priority,
      },
      {
        onSuccess: (created) => {
          if (milestoneId) {
            assignMilestone.mutate(
              { id: created.id, milestoneId },
              { onSettled: () => finish() }
            );
          } else {
            finish();
          }
        },
      }
    );
  }

  function finish() {
    onOpenChange(false);
    resetForm();
  }

  function resetForm() {
    setTitle("");
    setDescription("");
    setMotivation("");
    setSoftwareProjectId("");
    setPriority("medium");
    setMilestoneId(null);
    createEpic.reset();
  }

  function handleOpenChange(isOpen: boolean) {
    onOpenChange(isOpen);
    if (!isOpen) resetForm();
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>New Epic</DialogTitle>
          <DialogDescription>
            Create an Epic. Select a software project to develop against —
            its Stories and Tasks inherit this target, and starting a Task
            triggers a workflow run scoped to it.
          </DialogDescription>
        </DialogHeader>

        <DialogBody>
          <Field label="Title" htmlFor="epic-title" required>
            <Input
              id="epic-title"
              data-testid="create-epic-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Short feature name"
            />
          </Field>

          <Field label="Description" htmlFor="epic-desc" required>
            <Textarea
              id="epic-desc"
              data-testid="create-epic-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Detailed description of what to build..."
              rows={4}
            />
          </Field>

          <Field label="Motivation" htmlFor="epic-motivation">
            <Textarea
              id="epic-motivation"
              data-testid="create-epic-motivation"
              value={motivation}
              onChange={(e) => setMotivation(e.target.value)}
              placeholder="Why this feature matters..."
              rows={2}
            />
          </Field>

          <Field label="Software Project" htmlFor="epic-software-project" required>
            <SoftwareProjectSelect
              id="epic-software-project"
              value={softwareProjectId}
              onChange={handleSoftwareProjectChange}
              testId="create-epic-software-project-select"
            />
          </Field>

          <Field label="Priority" htmlFor="epic-priority">
            <PrioritySelect
              id="epic-priority"
              value={priority}
              onChange={setPriority}
              testId="create-epic-priority-select"
            />
          </Field>

          <Field label="Milestone" htmlFor="epic-milestone">
            <MilestoneSelect
              id="epic-milestone"
              value={milestoneId}
              onChange={setMilestoneId}
              softwareProjectId={softwareProjectId || undefined}
              testId="create-epic-milestone-select"
            />
          </Field>
        </DialogBody>

        <DialogFooter>
          {(createEpic.isError || assignMilestone.isError) && (
            <DialogError>
              Failed to create epic.
            </DialogError>
          )}
          <Button
            data-testid="create-epic-submit"
            onClick={handleCreate}
            disabled={
              !title.trim() ||
              !description.trim() ||
              !softwareProjectId ||
              createEpic.isPending ||
              assignMilestone.isPending
            }
          >
            {createEpic.isPending || assignMilestone.isPending ? "Creating..." : "Create"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
