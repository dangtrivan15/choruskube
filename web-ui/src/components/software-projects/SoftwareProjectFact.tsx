import { GitBranch, Layers } from "lucide-react";
import TruncatedText from "@/components/ui/TruncatedText";
import type { SoftwareProjectRef } from "@/lib/types";

/** A project's name beside its type's icon; a long name truncates inside its container. */
export function SoftwareProjectFact({
  project,
  "data-testid": testId,
}: {
  project: SoftwareProjectRef;
  "data-testid"?: string;
}) {
  const Icon = project.type === "repo_group" ? Layers : GitBranch;
  return (
    <span data-testid={testId} className="inline-flex min-w-0 max-w-full items-center gap-1">
      <Icon aria-hidden className="size-3 shrink-0" />
      <TruncatedText>{project.name}</TruncatedText>
    </span>
  );
}
