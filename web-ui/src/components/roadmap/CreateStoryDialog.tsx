import { useState } from "react";
import { useCreateStory } from "@/hooks/useStories";
import PrioritySelect from "@/components/roadmap/PrioritySelect";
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
  epicId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Create a Story under an Epic. Stories inherit the Epic's software project. */
export default function CreateStoryDialog({ epicId, open, onOpenChange }: Props) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  // Defaults to "medium", matching the backend's omitted-priority fallback.
  const [priority, setPriority] = useState<Priority>("medium");

  const createStory = useCreateStory(epicId);

  function handleCreate() {
    if (!title.trim() || !description.trim()) return;
    createStory.mutate(
      { title: title.trim(), description: description.trim(), priority },
      {
        onSuccess: () => {
          onOpenChange(false);
          resetForm();
        },
      }
    );
  }

  function resetForm() {
    setTitle("");
    setDescription("");
    setPriority("medium");
    createStory.reset();
  }

  function handleOpenChange(isOpen: boolean) {
    onOpenChange(isOpen);
    if (!isOpen) resetForm();
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>New Story</DialogTitle>
          <DialogDescription>
            Break this Epic into a Story. A run started from the Story plans
            and builds its Tasks.
          </DialogDescription>
        </DialogHeader>

        <DialogBody>
          <Field label="Title" htmlFor="story-title" required>
            <Input
              id="story-title"
              data-testid="create-story-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Short story name"
            />
          </Field>

          <Field label="Description" htmlFor="story-desc" required>
            <Textarea
              id="story-desc"
              data-testid="create-story-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Detailed description of this story..."
              rows={4}
            />
          </Field>

          <Field label="Priority" htmlFor="story-priority">
            <PrioritySelect
              id="story-priority"
              value={priority}
              onChange={setPriority}
              testId="create-story-priority-select"
            />
          </Field>
        </DialogBody>

        <DialogFooter>
          {createStory.isError && (
            <DialogError>
              Failed to create story.
            </DialogError>
          )}
          <Button
            data-testid="create-story-submit"
            onClick={handleCreate}
            disabled={!title.trim() || !description.trim() || createStory.isPending}
          >
            {createStory.isPending ? "Creating..." : "Create"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
