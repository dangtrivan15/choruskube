import { useState } from "react";
import { useCreateGitRepo } from "@/hooks/useGitRepos";
import { useAuth } from "@/components/AuthProvider";
import { isAuthEnabled } from "@/lib/oidc";
import { useGitHubCredential } from "@/hooks/useGitHubCredential";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, fieldHintId } from "@/components/ui/field";
import { Checkbox } from "@/components/ui/checkbox";
import RuntimeSelect from "@/components/projects/RuntimeSelect";
import StatusCallout from "@/components/ui/StatusCallout";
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

export default function CreateGitRepoDialog({ open, onOpenChange }: Props) {
  const [url, setUrl] = useState("");
  const [defaultBranch, setDefaultBranch] = useState("main");
  const [testCommand, setTestCommand] = useState("");
  const [agentImage, setAgentImage] = useState("");
  const [runtime, setRuntime] = useState("");
  const [enableDocker, setEnableDocker] = useState(false);
  const [dindImage, setDindImage] = useState("");
  const [agentMemoryRequest, setAgentMemoryRequest] = useState("");
  const [dindMemoryRequest, setDindMemoryRequest] = useState("");

  const { organizationId } = useAuth();
  // With auth off there is no organization credential and the lookup 404s,
  // so an ungated warning would always show.
  const credentialOrgId = isAuthEnabled() ? organizationId : undefined;
  const { data: gitHubCredential } = useGitHubCredential(credentialOrgId ?? "");
  const showCredentialBanner = credentialOrgId && gitHubCredential === null;

  const createGitRepo = useCreateGitRepo();

  function handleCreate() {
    if (!url.trim()) return;

    createGitRepo.mutate(
      {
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
      {
        onSuccess: () => {
          onOpenChange(false);
          resetForm();
        },
      }
    );
  }

  function resetForm() {
    setUrl("");
    setDefaultBranch("main");
    setTestCommand("");
    setAgentImage("");
    setRuntime("");
    setEnableDocker(false);
    setDindImage("");
    setAgentMemoryRequest("");
    setDindMemoryRequest("");
    createGitRepo.reset();
  }

  function handleOpenChange(isOpen: boolean) {
    onOpenChange(isOpen);
    if (!isOpen) resetForm();
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>New Git Repo</DialogTitle>
          <DialogDescription>
            Register a repository with its build and test configuration.
          </DialogDescription>
        </DialogHeader>

        <DialogBody>
          {showCredentialBanner && (
            <StatusCallout tone="warning" role="alert">
              No GitHub credential is configured. Repositories may not be accessible. Configure
              one in your organization&apos;s integrations.
            </StatusCallout>
          )}

          <Field label="Repository URL" htmlFor="repo-url" required>
            <Input
              id="repo-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://github.com/org/repo"
            />
          </Field>

          <Field label="Default Branch" htmlFor="repo-branch">
            <Input
              id="repo-branch"
              value={defaultBranch}
              onChange={(e) => setDefaultBranch(e.target.value)}
              placeholder="main"
            />
          </Field>

          <Field label="Test Command" htmlFor="repo-test-command">
            <Input
              id="repo-test-command"
              value={testCommand}
              onChange={(e) => setTestCommand(e.target.value)}
              placeholder="npm test"
            />
          </Field>

          <Field label="Agent Image" htmlFor="repo-image">
            <Input
              id="repo-image"
              value={agentImage}
              onChange={(e) => setAgentImage(e.target.value)}
              placeholder="agent:latest"
            />
          </Field>

          <Field label="Agent runtime" htmlFor="repo-runtime">
            <RuntimeSelect id="repo-runtime" value={runtime} onChange={setRuntime} />
          </Field>

          <Field label="Agent memory request" htmlFor="repo-agent-memory"
            description="Memory reserved for the agent container, e.g. 1792Mi. Its limit is 1.4× this. A deployment that caps requests allows at most its default.">
            <Input
              id="repo-agent-memory"
              aria-describedby={fieldHintId("repo-agent-memory")}
              value={agentMemoryRequest}
              onChange={(e) => setAgentMemoryRequest(e.target.value)}
              placeholder="deployment default"
            />
          </Field>

          <Field label="Enable Docker-in-Docker" htmlFor="repo-docker" orientation="horizontal">
            <Checkbox
              id="repo-docker"
              checked={enableDocker}
              onChange={(e) => setEnableDocker(e.target.checked)}
            />
          </Field>

          {enableDocker && (
            <Field label="Custom dind image" htmlFor="repo-dind-image">
              <Input
                id="repo-dind-image"
                value={dindImage}
                onChange={(e) => setDindImage(e.target.value)}
                placeholder="dind:latest"
              />
            </Field>
          )}

          {enableDocker && (
            <Field label="Dind memory request" htmlFor="repo-dind-memory"
              description="Memory reserved for the dind sidecar, e.g. 2Gi. Its limit is 1.4× this. A deployment that caps requests allows at most its default.">
              <Input
                id="repo-dind-memory"
                aria-describedby={fieldHintId("repo-dind-memory")}
                value={dindMemoryRequest}
                onChange={(e) => setDindMemoryRequest(e.target.value)}
                placeholder="deployment default"
              />
            </Field>
          )}

        </DialogBody>

        <DialogFooter>
          {createGitRepo.isError && (
            <DialogError>
              Failed to create git repo. It may already exist.
            </DialogError>
          )}
          <Button
            onClick={handleCreate}
            disabled={!url.trim() || createGitRepo.isPending}
          >
            {createGitRepo.isPending ? "Creating..." : "Create"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
