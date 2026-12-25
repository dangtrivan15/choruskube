import { useState, useEffect } from "react";
import { format } from "date-fns";
import { FileX } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { InlineLoading, ListState, listStatus } from "@/components/ui/ListState";
import { useArtifacts } from "@/hooks/useArtifacts";
import ArtifactViewerDialog from "./ArtifactViewerDialog";
import ArtifactRow from "./ArtifactRow";
import { SectionHeading } from "@/components/ui/SectionHeading";

interface ArtifactBrowserProps {
  runId: string;
  execId: string;
  filterArtifactNames?: string[];
  /** The run's `artifactsExpiredAt`: once set, its files are gone, so they are neither listed nor opened. */
  expiredAt?: string | null;
  /** The section heading's level; the approvals page keeps h4. */
  headingAs?: "h3" | "h4";
}

export default function ArtifactBrowser({
  runId,
  execId,
  filterArtifactNames,
  expiredAt,
  headingAs = "h4",
}: ArtifactBrowserProps) {
  const [expanded, setExpanded] = useState(true);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  const expired = expiredAt != null;
  const artifactsQuery = useArtifacts(runId, execId, !expired);
  const { data: artifacts, refetch } = artifactsQuery;

  // Reset selection when switching nodes
  useEffect(() => {
    setSelectedFile(null);
    setDialogOpen(false);
  }, [execId]);

  function handleFileClick(filename: string) {
    setSelectedFile(filename);
    setDialogOpen(true);
  }

  function handleDialogOpenChange(open: boolean) {
    setDialogOpen(open);
    if (!open) {
      setSelectedFile(null);
    }
  }

  const displayArtifacts =
    filterArtifactNames != null
      ? (artifacts ?? []).filter((a) => filterArtifactNames.includes(a.name))
      : artifacts;

  if (expired) {
    return (
      <div
        data-testid="artifacts-expired"
        className="flex items-center gap-1.5 text-xs text-muted-foreground"
      >
        <FileX aria-hidden className="size-3.5 shrink-0" />
        Artifacts expired on {format(new Date(expiredAt), "MMM d, yyyy")}
      </div>
    );
  }

  const status = listStatus(artifactsQuery, !displayArtifacts || displayArtifacts.length === 0);
  if (status === "loading") return <InlineLoading label="Loading artifacts..." />;
  if (status === "empty") return null;

  const ready = status === "ready";

  return (
    <>
      <div className="space-y-2" data-testid="artifact-browser">
        <SectionHeading
          as={headingAs}
          expanded={ready ? expanded : undefined}
          onExpandedChange={ready ? setExpanded : undefined}
        >
          Artifacts
          {ready && (
            <Badge variant="secondary" className="ml-1 text-xs">
              {displayArtifacts?.length}
            </Badge>
          )}
        </SectionHeading>

        <ListState
          status={status}
          error="Failed to load artifacts."
          errorTestId="artifact-browser-error"
          onRetry={() => refetch()}
        >
          {expanded && (
            <ul data-testid="artifact-browser-items" className="space-y-1">
              {displayArtifacts?.map((artifact) => (
                <li key={artifact.name}>
                  <ArtifactRow
                    label={artifact.name}
                    size={artifact.size}
                    onOpen={() => handleFileClick(artifact.name)}
                  />
                </li>
              ))}
            </ul>
          )}
        </ListState>
      </div>

      <ArtifactViewerDialog
        runId={runId}
        execId={execId}
        artifacts={displayArtifacts ?? []}
        selectedFile={selectedFile}
        open={dialogOpen}
        onOpenChange={handleDialogOpenChange}
        onFileChange={setSelectedFile}
      />
    </>
  );
}
