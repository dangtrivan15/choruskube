import { useState, useRef } from "react";
import FileUploadZone from "./FileUploadZone";
import { Play } from "lucide-react";
import { useTemplates } from "@/hooks/useTemplates";
import { useGitRepos } from "@/hooks/useGitRepos";
import { useStartRun } from "@/hooks/useRuns";
import { inferRunName } from "@/lib/inferRunName";
import { repoDisplayName } from "@/lib/utils";
import SoftwareProjectSelect from "@/components/software-projects/SoftwareProjectSelect";
import { Field } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

function GitRepoSelect({
  value,
  onChange,
  id,
}: {
  value: string;
  onChange: (v: string) => void;
  id?: string;
}) {
  const { data: reposPage } = useGitRepos({ size: 100 });
  const repos = reposPage?.content;
  const selected = repos?.find((r) => r.id === value);
  return (
    <Select value={value} onValueChange={(v) => onChange(v ?? "")}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue placeholder="Select a repository...">
          {selected ? repoDisplayName(selected.url) : undefined}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {repos?.map((r) => (
          <SelectItem key={r.id} value={r.id}>
            {repoDisplayName(r.url)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export default function StartRunDialog() {
  const [open, setOpen] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");
  const [inputValues, setInputValues] = useState<Record<string, unknown>>({});
  const [runName, setRunName] = useState("");
  const [inputFiles, setInputFiles] = useState<File[]>([]);
  const nameManuallyEdited = useRef(false);

  const { data: templatesPage, isLoading: templatesLoading } = useTemplates(true, undefined, { size: 100 });
  const templates = templatesPage?.content;
  const startRun = useStartRun();

  const selectedTemplate = templates?.find((t) => t.id === selectedTemplateId);
  const schema = selectedTemplate?.inputSchema ?? [];

  const hasRequiredMissing = schema.some((field) => {
    const val = inputValues[field.name];
    return field.required && (!val || !(val as string).trim?.());
  });

  function handleTemplateChange(v: string | null) {
    setSelectedTemplateId(v ?? "");
    const template = templates?.find((t) => t.id === v);
    const defaults: Record<string, unknown> = {};
    for (const field of template?.inputSchema ?? []) {
      if (field.default !== undefined && field.default !== null) {
        defaults[field.name] = field.default;
      }
    }
    setInputValues(defaults);

    // A name the user typed survives a template switch; only an inferred one is re-seeded.
    if (!nameManuallyEdited.current) {
      const newSchema = template?.inputSchema ?? [];
      setRunName(inferRunName(newSchema, defaults as Record<string, string>));
    }
  }

  function handleInputChange(name: string, value: unknown) {
    const nextValues = { ...inputValues, [name]: value };
    setInputValues(nextValues);

    // Auto-infer name only if user hasn't manually edited it
    if (!nameManuallyEdited.current) {
      setRunName(inferRunName(schema, nextValues as Record<string, string>));
    }
  }

  function handleNameChange(value: string) {
    nameManuallyEdited.current = true;
    setRunName(value);
  }

  function handleStart() {
    if (!selectedTemplateId) return;
    const trimmedName = runName.trim();
    startRun.mutate(
      {
        graphTemplateId: selectedTemplateId,
        inputs: inputValues,
        name: trimmedName || undefined,
        inputFiles,
      },
      {
        onSuccess: () => {
          setOpen(false);
          setSelectedTemplateId("");
          setInputValues({});
          setRunName("");
          nameManuallyEdited.current = false;
        },
      }
    );
  }

  function handleOpenChange(isOpen: boolean) {
    setOpen(isOpen);
    if (!isOpen) {
      setSelectedTemplateId("");
      setInputValues({});
      setRunName("");
      nameManuallyEdited.current = false;
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger render={<Button data-testid="start-run-button" />}>
        <Play className="size-4" />
        Start Run
      </DialogTrigger>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Start a New Run</DialogTitle>
          <DialogDescription>
            Select a graph template to start a new orchestration run.
          </DialogDescription>
        </DialogHeader>

        <DialogBody>
          <Select
            value={selectedTemplateId}
            onValueChange={handleTemplateChange}
          >
            <SelectTrigger data-testid="start-run-template-select" className="w-full">
              <SelectValue placeholder="Select a template...">
                {selectedTemplate
                  ? `${selectedTemplate.name} v${selectedTemplate.version}`
                  : undefined}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {templatesLoading && (
                <SelectItem value="" disabled>
                  Loading templates...
                </SelectItem>
              )}
              {templates?.map((t) => (
                <SelectItem key={t.id} value={t.id} disabled={!!t.standaloneStartRefusal}>
                  <span className="flex min-w-0 flex-col whitespace-normal">
                    <span>
                      {t.name} <span className="text-muted-foreground">v{t.version}</span>
                    </span>
                    {t.standaloneStartRefusal && (
                      <span className="text-xs text-muted-foreground">{t.standaloneStartRefusal}</span>
                    )}
                  </span>
                </SelectItem>
              ))}
              {templates && templates.length === 0 && (
                <SelectItem value="" disabled>
                  No templates available
                </SelectItem>
              )}
            </SelectContent>
          </Select>

          {selectedTemplateId && (
            <Field label="Run name" htmlFor="run-name">
              <Input
                id="run-name"
                data-testid="start-run-name-input"
                type="text"
                value={runName}
                onChange={(e) => handleNameChange(e.target.value)}
                placeholder="Auto-generated from inputs"
                maxLength={30}
              />
            </Field>
          )}

          {schema.length > 0 && (
            <div className="flex flex-col gap-3">
              {schema.map((field) => (
                <Field
                  key={field.name}
                  label={field.label}
                  htmlFor={`input-${field.name}`}
                  required={field.required}
                >
                  {field.type === "software_project_id" ? (
                    <SoftwareProjectSelect
                      id={`input-${field.name}`}
                      value={(inputValues[field.name] as string) || ""}
                      onChange={(v) => handleInputChange(field.name, v)}
                      testId="start-run-software-project-select"
                    />
                  ) : field.type === "git_repo" ? (
                    <GitRepoSelect
                      id={`input-${field.name}`}
                      value={(inputValues[field.name] as string) || ""}
                      onChange={(v) => handleInputChange(field.name, v)}
                    />
                  ) : field.type === "textarea" ? (
                    <Textarea
                      id={`input-${field.name}`}
                      value={(inputValues[field.name] as string) ?? ""}
                      onChange={(e) => handleInputChange(field.name, e.target.value)}
                      className="max-h-48"
                    />
                  ) : (
                    <Input
                      id={`input-${field.name}`}
                      type={field.type === "number" ? "number" : "text"}
                      value={(inputValues[field.name] as string) ?? ""}
                      onChange={(e) => handleInputChange(field.name, e.target.value)}
                    />
                  )}
                </Field>
              ))}
            </div>
          )}

          <FileUploadZone onFilesChange={setInputFiles} disabled={startRun.isPending} />
        </DialogBody>

        <DialogFooter>
          <Button
            data-testid="start-run-submit"
            onClick={handleStart}
            disabled={!selectedTemplateId || hasRequiredMissing || startRun.isPending}
          >
            {startRun.isPending ? "Starting..." : "Start"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
