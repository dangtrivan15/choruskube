import { useState, useEffect } from "react";
import { useUpdateGitRepo } from "@/hooks/useGitRepos";
import type { GitRepoResponse } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import RuntimeSelect from "@/components/projects/RuntimeSelect";
import {
  Dialog,
  DialogContent,
  DialogDescription,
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

        <div className="min-h-0 flex-1 overflow-y-auto py-2 flex flex-col gap-4 -mx-4 px-4">
          <div className="flex flex-col gap-1">
            <label htmlFor="edit-repo-url" className="text-sm font-medium">
              Repository URL <span className="text-destructive">*</span>
            </label>
            <Input
              id="edit-repo-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="edit-repo-branch" className="text-sm font-medium">
              Default Branch
            </label>
            <Input
              id="edit-repo-branch"
              value={defaultBranch}
              onChange={(e) => setDefaultBranch(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="edit-repo-test" className="text-sm font-medium">
              Test Command
            </label>
            <Input
              id="edit-repo-test"
              value={testCommand}
              onChange={(e) => setTestCommand(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="edit-repo-image" className="text-sm font-medium">
              Agent Image
            </label>
            <Input
              id="edit-repo-image"
              value={agentImage}
              onChange={(e) => setAgentImage(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="edit-repo-runtime" className="text-sm font-medium">
              Agent runtime
            </label>
            <RuntimeSelect id="edit-repo-runtime" value={runtime} onChange={setRuntime} />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="edit-repo-agent-memory" className="text-sm font-medium">
              Agent memory request
            </label>
            <Input
              id="edit-repo-agent-memory"
              value={agentMemoryRequest}
              onChange={(e) => setAgentMemoryRequest(e.target.value)}
              placeholder="deployment default"
            />
            <p className="text-xs text-muted-foreground">
              Memory reserved for the agent container, e.g. 1792Mi. Its limit is 1.4× this. A deployment that caps requests allows at most its default.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <input
              id="edit-repo-docker"
              type="checkbox"
              checked={enableDocker}
              onChange={(e) => setEnableDocker(e.target.checked)}
              className="size-4 rounded border"
            />
            <label htmlFor="edit-repo-docker" className="text-sm font-medium">
              Enable Docker-in-Docker
            </label>
          </div>

          {enableDocker && (
            <div className="flex flex-col gap-1">
              <label htmlFor="edit-repo-dind-image" className="text-sm font-medium">
                Custom dind image
              </label>
              <Input
                id="edit-repo-dind-image"
                value={dindImage}
                onChange={(e) => setDindImage(e.target.value)}
                placeholder="dind:latest"
              />
            </div>
          )}

          {enableDocker && (
            <div className="flex flex-col gap-1">
              <label htmlFor="edit-repo-dind-memory" className="text-sm font-medium">
                Dind memory request
              </label>
              <Input
                id="edit-repo-dind-memory"
                value={dindMemoryRequest}
                onChange={(e) => setDindMemoryRequest(e.target.value)}
                placeholder="deployment default"
              />
              <p className="text-xs text-muted-foreground">
                Memory reserved for the dind sidecar, e.g. 2Gi. Its limit is 1.4× this. A deployment that caps requests allows at most its default.
              </p>
            </div>
          )}
        </div>

        <DialogFooter>
          {updateGitRepo.isError && (
            <p className="text-sm text-destructive mr-auto">
              Failed to update git repo.
            </p>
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
