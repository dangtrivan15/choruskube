import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { InlineLoading, ListState, listStatus } from "@/components/ui/ListState";
import { useArtifactsForGroups } from "@/hooks/useArtifacts";
import ArtifactViewerDialog from "./ArtifactViewerDialog";
import ArtifactRow from "./ArtifactRow";
import type { ResolvedArtifactGroup, ArtifactEntry } from "@/lib/types";
import { SectionHeading } from "@/components/ui/SectionHeading";
import { MAPS_ARTIFACT } from "@/lib/planMaps";

interface ArtifactListProps {
  runId: string;
  groups: ResolvedArtifactGroup[];
}

interface FlatArtifact {
  nodeLabel: string;
  execId: string;
  name: string;
  size: number;
}

export default function ArtifactList({ runId, groups }: ArtifactListProps) {
  const [expanded, setExpanded] = useState(true);
  const [selected, setSelected] = useState<{ execId: string; filename: string } | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  const resolvedGroups = groups.filter((g) => g.nodeExecutionId != null);
  const queries = useArtifactsForGroups(runId, resolvedGroups);

  const flatArtifacts: FlatArtifact[] = [];
  resolvedGroups.forEach((g, i) => {
    const entries: ArtifactEntry[] = queries[i]?.data ?? [];
    // A declared maps.json is shown by ArchitectureChanges, not as a file.
    const filtered =
      g.artifacts.length > 0
        ? entries.filter(
            (a) => a.name !== MAPS_ARTIFACT && g.artifacts.some((declared) => declared.name === a.name),
          )
        : entries;
    filtered.forEach((a) => {
      flatArtifacts.push({
        nodeLabel: g.nodeLabel,
        execId: g.nodeExecutionId!,
        name: a.name,
        size: a.size,
      });
    });
  });

  const failed = queries.some((q) => q.isError && q.data === undefined);
  const status = listStatus(
    {
      isLoading: queries.some((q) => q.isLoading),
      isError: failed,
      data: failed ? undefined : flatArtifacts,
    },
    flatArtifacts.length === 0,
  );
  if (status === "loading") return <InlineLoading label="Loading artifacts..." />;
  if (status === "empty") return null;

  const ready = status === "ready";

  const dialogArtifacts: ArtifactEntry[] = selected
    ? flatArtifacts
        .filter((a) => a.execId === selected.execId)
        .map((a) => ({ name: a.name, size: a.size, lastModified: "" })) // lastModified not rendered by dialog
    : [];

  return (
    <div data-testid="artifact-list" className="space-y-2">
      <SectionHeading
        as="h3"
        expanded={ready ? expanded : undefined}
        onExpandedChange={ready ? setExpanded : undefined}
      >
        Artifacts
        {ready && (
          <Badge variant="secondary" className="ml-1 text-xs">
            {flatArtifacts.length}
          </Badge>
        )}
      </SectionHeading>

      <ListState
        status={status}
        error="Failed to load artifacts."
        errorTestId="artifact-list-error"
        onRetry={() => Promise.all(queries.map((q) => q.refetch()))}
      >
        {expanded && (
          <ul data-testid="artifact-list-items" className="space-y-1">
            {flatArtifacts.map((artifact, idx) => (
              <li key={`${artifact.execId}-${artifact.name}-${idx}`}>
                <ArtifactRow
                  label={`${artifact.nodeLabel}/${artifact.name}`}
                  size={artifact.size}
                  onOpen={() => {
                    setSelected({ execId: artifact.execId, filename: artifact.name });
                    setDialogOpen(true);
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </ListState>

      <ArtifactViewerDialog
        runId={runId}
        execId={selected?.execId ?? ""}
        artifacts={dialogArtifacts}
        selectedFile={selected?.filename ?? null}
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) setSelected(null);
        }}
        onFileChange={(filename) => {
          if (selected) setSelected({ ...selected, filename });
        }}
      />
    </div>
  );
}
