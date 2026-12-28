import { useState } from "react";
import { FileText, ImageOff } from "lucide-react";
import { InlineLoading, ListState, listStatus } from "@/components/ui/ListState";
import { Card } from "@/components/ui/card";
import MarkdownViewer from "@/components/ui/MarkdownViewer";
import { useArtifactContent } from "@/hooks/useArtifacts";
import { artifactUrl, RefusedPathError } from "@/lib/api";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import type { ArtifactEntry } from "@/lib/types";

interface ArtifactViewerDialogProps {
  runId: string;
  execId: string;
  artifacts: ArtifactEntry[];
  selectedFile: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onFileChange: (filename: string) => void;
}

const IMAGE_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".svg",
]);

const BINARY_EXTENSIONS = new Set([
  ".pdf", ".zip", ".gz", ".tar", ".7z", ".rar",
  ".exe", ".dll", ".so", ".dylib",
  ".wasm", ".bin",
]);

function isImageFile(filename: string): boolean {
  const lower = filename.toLowerCase();
  return [...IMAGE_EXTENSIONS].some((ext) => lower.endsWith(ext));
}

function isBinaryFile(filename: string): boolean {
  const lower = filename.toLowerCase();
  return (
    [...BINARY_EXTENSIONS].some((ext) => lower.endsWith(ext)) ||
    isImageFile(lower)
  );
}

export default function ArtifactViewerDialog({
  runId,
  execId,
  artifacts,
  selectedFile,
  open,
  onOpenChange,
  onFileChange,
}: ArtifactViewerDialogProps) {
  const { data: content, isLoading, isError, error, refetch } = useArtifactContent(
    runId,
    execId,
    selectedFile && !isBinaryFile(selectedFile) ? selectedFile : null
  );

  const [imgError, setImgError] = useState<string | null>(null);

  const renderContent = () => {
    if (!selectedFile) return null;

    // Image files → inline <img> preview
    if (isImageFile(selectedFile)) {
      const src = artifactUrl(runId, execId, selectedFile);
      if (src === null || imgError === selectedFile) {
        return (
          <Card className="flex flex-col items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
            <ImageOff className="h-8 w-8" />
            <p>Failed to load image</p>
            <p className="text-xs">{selectedFile}</p>
          </Card>
        );
      }
      return (
        <div className="flex items-center justify-center p-4">
          <img
            src={src}
            alt={selectedFile}
            className="max-h-[60vh] max-w-full rounded border object-contain"
            onError={() => setImgError(selectedFile)}
          />
        </div>
      );
    }

    // Non-image binary files → placeholder
    if (isBinaryFile(selectedFile)) {
      return (
        <Card className="flex flex-col items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
          <FileText className="h-8 w-8" />
          <p>Binary file &mdash; preview not available</p>
          <p className="text-xs">{selectedFile}</p>
        </Card>
      );
    }

    // Loading / error states for text content
    const contentStatus = listStatus({ isLoading, isError, data: content }, false);
    if (contentStatus === "loading" || contentStatus === "error") {
      return (
        <ListState
          status={contentStatus}
          loading={<InlineLoading label="Loading..." />}
          error="Failed to load file content."
          onRetry={error instanceof RefusedPathError ? undefined : () => refetch()}
        />
      );
    }

    // Markdown files
    if (selectedFile.endsWith(".md") && content) {
      return (
        <MarkdownViewer
          content={content}
          maxHeight=""
          artifactContext={{ runId, execId }}
        />
      );
    }

    // Plain text fallback
    return (
      <Card render={<pre />} className="overflow-auto p-3 text-xs whitespace-pre-wrap">
        {content}
      </Card>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="3xl" data-testid="artifact-viewer-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileText className="h-4 w-4" />
            {selectedFile ?? "Artifact Viewer"}
          </DialogTitle>
          <DialogDescription>
            Viewing artifact file contents
          </DialogDescription>
        </DialogHeader>

        {/* File switcher pills */}
        {artifacts.length > 1 && (
          <div
            data-testid="artifact-file-switcher"
            className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto"
          >
            {artifacts.map((artifact) => (
              <button
                key={artifact.name}
                type="button"
                onClick={() => onFileChange(artifact.name)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                  selectedFile === artifact.name
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground"
                }`}
              >
                {artifact.name}
              </button>
            ))}
          </div>
        )}

        {/* Content area */}
        <div
          data-testid="artifact-viewer-content"
          className="min-h-64 flex-1 overflow-auto"
        >
          {renderContent()}
        </div>
      </DialogContent>
    </Dialog>
  );
}
