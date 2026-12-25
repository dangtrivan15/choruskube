import { useState } from "react";
import { Link } from "react-router";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { Skeleton } from "@/components/ui/skeleton";
import EmptyState from "@/components/ui/EmptyState";
import { ListState, listStatus } from "@/components/ui/ListState";
import MarkdownViewer from "@/components/ui/MarkdownViewer";
import { SectionHeading } from "@/components/ui/SectionHeading";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  useStorySpec,
  useStorySpecVersion,
  useStorySpecVersions,
} from "@/hooks/useStorySpec";
import type { StoryResponse, StorySpecResponse } from "@/lib/types";

interface StorySpecPanelProps {
  story: StoryResponse;
}

/** The Story's approved spec and its earlier versions. */
export default function StorySpecPanel({ story }: StorySpecPanelProps) {
  const hasSpec = story.specVersion != null;

  // The Story already says whether a spec exists, so a known-absent spec is not fetched for its 404.
  const specQuery = useStorySpec(hasSpec ? story.id : undefined);
  const { data: versions } = useStorySpecVersions(hasSpec ? story.id : undefined);

  const [pickedVersion, setPickedVersion] = useState<number | null>(null);

  const current = specQuery.data ?? null;
  const viewingOlder = pickedVersion != null && current != null && pickedVersion !== current.version;
  const olderQuery = useStorySpecVersion(story.id, viewingOlder ? pickedVersion : null);
  const shown: StorySpecResponse | null = viewingOlder ? (olderQuery.data ?? null) : current;
  const shownLoading = specQuery.isLoading || (viewingOlder && olderQuery.isLoading);

  const versionOptions = [...(versions ?? [])].sort((a, b) => b.version - a.version);
  if (current && !versionOptions.some((v) => v.version === current.version)) {
    versionOptions.unshift({ version: current.version, approvedAt: current.approvedAt, runId: current.runId });
  }

  return (
    <section data-testid="story-spec-panel" className="space-y-4">
      <SectionHeading
        as="h2"
        variant="title"
        actions={
          current && (
            <Select
              value={String(pickedVersion ?? current.version)}
              onValueChange={(v) => {
                // The current version is stored as null so a newer approval replaces it on screen.
                if (v) setPickedVersion(Number(v) === current.version ? null : Number(v));
              }}
            >
              <SelectTrigger
                data-testid="story-spec-version-select"
                aria-label="Spec version"
                size="sm"
                className="w-auto"
              >
                <SelectValue>{versionLabel(pickedVersion ?? current.version, current.version)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {versionOptions.map((v) => (
                  <SelectItem
                    key={v.version}
                    value={String(v.version)}
                    data-testid={`story-spec-version-option-${v.version}`}
                  >
                    {versionLabel(v.version, current.version)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )
        }
      >
        Spec
      </SectionHeading>

      {!hasSpec && (
        <EmptyState
          variant="inline"
          data-testid="story-spec-empty"
          title="No spec yet. A story run records one when it finishes."
        />
      )}

      {hasSpec && (
        <ListState
          status={listStatus(specQuery, false) === "error" ? "error" : "ready"}
          error="Failed to load the Story spec."
          errorTestId="story-spec-error"
          onRetry={() => specQuery.refetch()}
        />
      )}
      {viewingOlder && (
        <ListState
          status={listStatus(olderQuery, false) === "error" ? "error" : "ready"}
          error={`Failed to load spec v${pickedVersion}.`}
          errorTestId="story-spec-version-error"
          onRetry={() => olderQuery.refetch()}
        />
      )}
      {hasSpec && shownLoading && <Skeleton className="h-24 w-full" />}
      {shown && !shownLoading && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            v{shown.version} approved <RelativeTime date={shown.approvedAt} />
            {shown.runId && (
              <>
                {" · "}
                <Link data-testid="story-spec-run-link" to={`/runs/${shown.runId}`} className="underline">
                  run
                </Link>
              </>
            )}
          </p>
          <MarkdownViewer content={shown.content} variant="body" headingLevel={3} />
        </div>
      )}
    </section>
  );
}

function versionLabel(version: number, currentVersion: number) {
  return version === currentVersion ? `v${version} (current)` : `v${version}`;
}
