import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, fieldHintId } from "@/components/ui/field";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import RuntimeSelect from "@/components/projects/RuntimeSelect";
import type { RepoGroupRequest } from "@/lib/types";
import { DialogBody, DialogError } from "@/components/ui/dialog";

interface RepoGroupFormProps {
  /** Optional initial values. Useful for an Edit flow (deferred). */
  initial?: Partial<RepoGroupRequest>;
  /** All git repos the user can pick from. */
  availableRepos: { id: string; name: string }[];
  /** Called with the assembled request body on Save. */
  onSubmit: (body: RepoGroupRequest) => void;
  /** Label for the primary action button. Defaults to "Save". */
  submitLabel?: string;
  /** Mirror the mutation's {@code isPending} to drive button copy / disabled state. */
  submitting?: boolean;
  /** Inline error message (e.g. from a failed mutation). */
  error?: string | null;
  /** Called with the current member selection (click order) whenever it changes. */
  onSelectionChange?: (memberRepoIds: string[]) => void;
  /** Extra sections rendered after the members list, inside the scrolling body. */
  children?: ReactNode;
}

/**
 * Controlled form for creating (and later, editing) a RepoGroup.
 *
 * Member selection order is significant — the position of an id in
 * {@code memberRepoIds} reflects the order the user clicked the checkboxes
 * in, not the order they appear in {@code availableRepos}. Toggling a member
 * off and re-on appends it at the end so re-clicks "move" the position.
 *
 * Empty optional fields ({@code agentImage}, {@code description}, the memory
 * requests, {@code runtime}) are sent as {@code null}, matching the {@code RepoGroupRequest}
 * optional+nullable shape.
 */
export default function RepoGroupForm({
  initial,
  availableRepos,
  onSubmit,
  submitLabel = "Save",
  submitting = false,
  error = null,
  onSelectionChange,
  children,
}: RepoGroupFormProps) {
  const [name, setName] = useState(initial?.name ?? "");
  const [agentImage, setAgentImage] = useState(initial?.agentImage ?? "");
  const [runtime, setRuntime] = useState(initial?.runtime ?? "");
  const [enableDocker, setEnableDocker] = useState(initial?.enableDocker ?? false);
  const [dindImage, setDindImage] = useState(initial?.dindImage ?? "");
  const [agentMemoryRequest, setAgentMemoryRequest] = useState(initial?.agentMemoryRequest ?? "");
  const [dindMemoryRequest, setDindMemoryRequest] = useState(initial?.dindMemoryRequest ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [selected, setSelected] = useState<string[]>(initial?.memberRepoIds ?? []);

  const trimmedName = name.trim();
  const canSave = trimmedName.length > 0 && selected.length > 0;

  function toggleMember(id: string) {
    const next = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
    setSelected(next);
    onSelectionChange?.(next);
  }

  function handleSubmit() {
    if (!canSave) return;
    onSubmit({
      name: trimmedName,
      agentImage: agentImage.trim() ? agentImage.trim() : null,
      runtime: runtime || null,
      enableDocker,
      dindImage: enableDocker ? dindImage.trim() || undefined : undefined,
      agentMemoryRequest: agentMemoryRequest.trim() || null,
      dindMemoryRequest: enableDocker ? dindMemoryRequest.trim() || null : null,
      description: description.trim() ? description.trim() : null,
      memberRepoIds: selected,
    });
  }

  return (
    <>
      <DialogBody>
        <Field label="Name" htmlFor="repo-group-name" required>
          <Input
            id="repo-group-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="my-monorepo"
          />
        </Field>

        <Field label="Agent Image" htmlFor="repo-group-image">
          <Input
            id="repo-group-image"
            value={agentImage}
            onChange={(e) => setAgentImage(e.target.value)}
            placeholder="agent:latest"
          />
        </Field>

        <Field label="Agent runtime" htmlFor="repo-group-runtime">
          <RuntimeSelect id="repo-group-runtime" value={runtime} onChange={setRuntime} />
        </Field>

        <Field label="Agent memory request" htmlFor="repo-group-agent-memory"
          description="Memory reserved for the agent container, e.g. 1792Mi. Its limit is 1.4× this. A deployment that caps requests allows at most its default.">
          <Input
            id="repo-group-agent-memory"
            aria-describedby={fieldHintId("repo-group-agent-memory")}
            value={agentMemoryRequest}
            onChange={(e) => setAgentMemoryRequest(e.target.value)}
            placeholder="deployment default"
          />
        </Field>

        <Field label="Enable Docker-in-Docker" htmlFor="repo-group-docker" orientation="horizontal">
          <Checkbox
            id="repo-group-docker"
            checked={enableDocker}
            onChange={(e) => setEnableDocker(e.target.checked)}
          />
        </Field>

        {enableDocker && (
          <Field label="Custom dind image" htmlFor="repo-group-dind-image"
            description="Overrides the default Docker-in-Docker image for runs of this group.">
            <Input
              id="repo-group-dind-image"
              aria-describedby={fieldHintId("repo-group-dind-image")}
              value={dindImage}
              onChange={(e) => setDindImage(e.target.value)}
              placeholder="dind:latest"
            />
          </Field>
        )}

        {enableDocker && (
          <Field label="Dind memory request" htmlFor="repo-group-dind-memory"
            description="Memory reserved for the dind sidecar, e.g. 2Gi. Its limit is 1.4× this. A deployment that caps requests allows at most its default.">
            <Input
              id="repo-group-dind-memory"
              aria-describedby={fieldHintId("repo-group-dind-memory")}
              value={dindMemoryRequest}
              onChange={(e) => setDindMemoryRequest(e.target.value)}
              placeholder="deployment default"
            />
          </Field>
        )}

        <Field label="Description" htmlFor="repo-group-description">
          <Textarea
            id="repo-group-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What this group is for"
          />
        </Field>

        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">
            Members <span className="text-destructive">*</span>
          </span>
          {availableRepos.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No repositories available. Register a Git repo first.
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {availableRepos.map((r) => {
                const checked = selected.includes(r.id);
                const inputId = `repo-group-member-${r.id}`;
                return (
                  <Field key={r.id} label={r.name} htmlFor={inputId} orientation="horizontal" labelVariant="plain">
                    <Checkbox
                      id={inputId}
                      aria-label={r.name}
                      checked={checked}
                      onChange={() => toggleMember(r.id)}
                    />
                  </Field>
                );
              })}
            </div>
          )}
        </div>

        {children}
      </DialogBody>

      <div className="flex items-center justify-end gap-2">
        {error && (
          <DialogError>{error}</DialogError>
        )}
        <Button onClick={handleSubmit} disabled={!canSave || submitting}>
          {submitting ? "Saving..." : submitLabel}
        </Button>
      </div>
    </>
  );
}
