import { useState, useEffect } from "react";
import { useUpdateGitRepo } from "@/hooks/useGitRepos";
import type { GitRepoResponse } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, fieldHintId } from "@/components/ui/field";
import { Checkbox } from "@/components/ui/checkbox";
import RuntimeSelect from "@/components/projects/RuntimeSelect";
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
  gitRepo: GitRepoResponse | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function EditGitRepoDialog({ gitRepo, open, onOpenChange }: Props) {
  const [url, setUrl] = useState("");
  const [defaultBranch, setDefaultBranch] = useState("main");
  const [testCommand, setTestCommand] = useState("");
  const [agentImage, setAgentImage] = useState("");
  const [runtime, setRuntime] = useState("");
  const [enableDocker, setEnableDocker] = useState(false);
  const [dindImage, setDindImage] = useState("");
  const [agentMemoryRequest, setAgentMemoryRequest] = useState("");
  const [dindMemoryRequest, setDindMemoryRequest] = useState("");

  const updateGitRepo = useUpdateGitRepo();

  useEffect(() => {
    if (gitRepo) {
      setUrl(gitRepo.url);
      setDefaultBranch(gitRepo.defaultBranch);
      setTestCommand(gitRepo.testCommand ?? "");
      setAgentImage(gitRepo.agentImage ?? "");
      setRuntime(gitRepo.runtime ?? "");
      setEnableDocker(gitRepo.enableDocker);
      setDindImage(gitRepo.dindImage ?? "");
      setAgentMemoryRequest(gitRepo.agentMemoryRequest ?? "");
      setDindMemoryRequest(gitRepo.dindMemoryRequest ?? "");
    }
  }, [gitRepo]);

  function handleSave() {
    if (!gitRepo || !url.trim()) return;

    updateGitRepo.mutate(
      {
        id: gitRepo.id,
        body: {
          url: url.trim(),
          defaultBranch: defaultBranch.trim() || "main",
          testCommand: testCommand.trim() || undefined,
          agentImage: agentImage.trim() || undefined,
          runtime: runtime || undefined,
          enableDocker,
          dindImage: dindImage.trim() || undefined,
          agentMemoryRequest: agentMemoryRequest.trim() || null,
          dindMemoryRequest: enableDocker ? dindMemoryRequest.trim() || null : null,
        },
      },
      { onSuccess: () => onOpenChange(false) }
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Edit Git Repo</DialogTitle>
          <DialogDescription>Update repository configuration.</DialogDescription>
        </DialogHeader>

        <DialogBody>
          <Field label="Repository URL" htmlFor="edit-repo-url" required>
            <Input
              id="edit-repo-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </Field>

          <Field label="Default Branch" htmlFor="edit-repo-branch">
            <Input
              id="edit-repo-branch"
              value={defaultBranch}
              onChange={(e) => setDefaultBranch(e.target.value)}
            />
          </Field>

          <Field label="Test Command" htmlFor="edit-repo-test">
            <Input
              id="edit-repo-test"
              value={testCommand}
              onChange={(e) => setTestCommand(e.target.value)}
            />
          </Field>

          <Field label="Agent Image" htmlFor="edit-repo-image">
            <Input
              id="edit-repo-image"
              value={agentImage}
              onChange={(e) => setAgentImage(e.target.value)}
            />
          </Field>

          <Field label="Agent runtime" htmlFor="edit-repo-runtime">
            <RuntimeSelect id="edit-repo-runtime" value={runtime} onChange={setRuntime} />
          </Field>

          <Field label="Agent memory request" htmlFor="edit-repo-agent-memory"
            description="Memory reserved for the agent container, e.g. 1792Mi. Its limit is 1.4× this. A deployment that caps requests allows at most its default.">
            <Input
              id="edit-repo-agent-memory"
              aria-describedby={fieldHintId("edit-repo-agent-memory")}
              value={agentMemoryRequest}
              onChange={(e) => setAgentMemoryRequest(e.target.value)}
              placeholder="deployment default"
            />
          </Field>

          <Field label="Enable Docker-in-Docker" htmlFor="edit-repo-docker" orientation="horizontal">
            <Checkbox
              id="edit-repo-docker"
              checked={enableDocker}
              onChange={(e) => setEnableDocker(e.target.checked)}
            />
          </Field>

          {enableDocker && (
            <Field label="Custom dind image" htmlFor="edit-repo-dind-image">
              <Input
                id="edit-repo-dind-image"
                value={dindImage}
                onChange={(e) => setDindImage(e.target.value)}
                placeholder="dind:latest"
              />
            </Field>
          )}

          {enableDocker && (
            <Field label="Dind memory request" htmlFor="edit-repo-dind-memory"
              description="Memory reserved for the dind sidecar, e.g. 2Gi. Its limit is 1.4× this. A deployment that caps requests allows at most its default.">
              <Input
                id="edit-repo-dind-memory"
                aria-describedby={fieldHintId("edit-repo-dind-memory")}
                value={dindMemoryRequest}
                onChange={(e) => setDindMemoryRequest(e.target.value)}
                placeholder="deployment default"
              />
            </Field>
          )}
        </DialogBody>

        <DialogFooter>
          {updateGitRepo.isError && (
            <DialogError>
              Failed to update git repo.
            </DialogError>
          )}
          <Button
            onClick={handleSave}
            disabled={!url.trim() || updateGitRepo.isPending}
          >
            {updateGitRepo.isPending ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
