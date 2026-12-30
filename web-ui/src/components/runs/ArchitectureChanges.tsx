import { useMemo, useState } from "react";
import { Maximize2 } from "lucide-react";
import { ArchCanvas, type ArchCanvasEvent, type Theme as BoxTheme } from "@archcanvas/react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { InlineLoading } from "@/components/ui/ListState";
import { SectionHeading } from "@/components/ui/SectionHeading";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { usePlanMaps } from "@/hooks/usePlanMaps";
import { useTheme } from "@/hooks/useTheme";
import { readArchCanvasPalette } from "@/lib/archcanvasTheme";
import type { ResolvedArtifactGroup } from "@/lib/types";

interface ArchitectureChangesProps {
  runId: string;
  groups: ResolvedArtifactGroup[] | null | undefined;
}

// The maps are agent-written, so a link in them is opened only when it is a web page.
function openWebLink(url: string) {
  let protocol: string;
  try {
    protocol = new URL(url).protocol;
  } catch {
    return;
  }
  if (protocol === "http:" || protocol === "https:") window.open(url, "_blank", "noopener,noreferrer");
}

function handleBoxEvent(event: ArchCanvasEvent) {
  if (event.type === "openExternal") openWebLink(event.url);
  else if (event.type === "error") console.warn(`ArchCanvas ${event.code}: ${event.message}`);
}

/** The plan's architecture map before and after, walked change by change. ArchCanvas allows one box per page. */
export default function ArchitectureChanges({ runId, groups }: ArchitectureChangesProps) {
  const maps = usePlanMaps(runId, groups);
  const { theme } = useTheme();
  const [expanded, setExpanded] = useState(true);
  const [largeView, setLargeView] = useState(false);
  const [pickedRepo, setPickedRepo] = useState<string | null>(null);
  // The tokens are re-read on each theme switch: the store flips the .dark class before it notifies.
  const boxTheme = useMemo<BoxTheme>(() => ({ mode: theme, palette: readArchCanvasPalette() }), [theme]);

  if (maps.status === "none") return null;

  const repos = maps.status === "ready" ? maps.repos : [];
  const shown = repos.find((r) => r.repo === pickedRepo) ?? repos[0];

  const picker = repos.length > 1 && (
    <Select value={shown.repo} onValueChange={(v) => v && setPickedRepo(v)}>
      <SelectTrigger
        data-testid="architecture-repo-picker"
        aria-label="Repository"
        size="sm"
        className="w-auto max-w-48"
      >
        <SelectValue>{shown.repo}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {repos.map((r) => (
          <SelectItem key={r.repo} value={r.repo} data-testid={`architecture-repo-option-${r.repo}`}>
            {r.repo}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  const box = shown && (
    <ArchCanvas
      key={shown.repo}
      contractVersion={1}
      mode="view"
      files={shown.after}
      baseline={shown.before}
      changeNotes={shown.notes}
      theme={boxTheme}
      onEvent={handleBoxEvent}
    />
  );

  return (
    <div data-testid="architecture-changes" className="space-y-2">
      <SectionHeading
        as="h3"
        expanded={shown ? expanded : undefined}
        onExpandedChange={shown ? setExpanded : undefined}
        actions={
          shown && (
            <>
              {picker}
              {/* The box lays out a step's details over its canvas below about 1100px, so a walk needs
                  the large view; the inline box is the overview. */}
              <Button
                variant="outline"
                size="xs"
                onClick={() => setLargeView(true)}
                aria-label="Expand architecture changes"
              >
                <Maximize2 data-icon="inline-start" />
                Expand
              </Button>
            </>
          )
        }
      >
        Architecture changes
      </SectionHeading>

      {maps.status === "loading" && <InlineLoading label="Loading the architecture maps..." />}
      {maps.status === "error" && (
        <p data-testid="architecture-changes-error" className="text-sm text-muted-foreground">
          {maps.error}
        </p>
      )}

      {/* A second mounted box shows ArchCanvas's one-per-page card. The dialog holds the box only while
          open, so closing swaps it back inline in one commit while the popup's exit animation runs. */}
      {shown && expanded && !largeView && (
        <div
          data-testid="architecture-changes-box"
          className="h-[min(32rem,70vh)] overflow-hidden rounded-md border border-input"
        >
          {box}
        </div>
      )}
      {shown && (
        <Dialog open={largeView} onOpenChange={setLargeView}>
          <DialogContent
            data-testid="architecture-changes-dialog"
            className="h-[90vh] overflow-hidden sm:max-w-[min(110rem,calc(100%-4rem))] md:max-h-[90vh]"
          >
            <DialogHeader className="flex-row items-center gap-3 pr-10">
              <DialogTitle>Architecture changes</DialogTitle>
              {picker}
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-hidden rounded-md border border-input">{largeView && box}</div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
