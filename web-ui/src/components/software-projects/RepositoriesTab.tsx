import { useState } from "react";
import { usePageClamp } from "@/hooks/usePageClamp";
import { useGitRepos, useDeleteGitRepo } from "@/hooks/useGitRepos";
import { Pencil, Trash2 } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableEmptyRow,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TableErrorRow, listStatus } from "@/components/ui/ListState";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { STATUS_TONE_CLASSES } from "@/lib/statusColors";
import TruncatedText from "@/components/ui/TruncatedText";
import Pagination from "@/components/ui/Pagination";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import type { GitRepoResponse, PaginationParams } from "@/lib/types";
import Authorized from "@/components/Authorized";
import { RelativeTime } from "@/components/ui/RelativeTime";
import CreateGitRepoDialog from "@/components/git-repos/CreateGitRepoDialog";
import EditGitRepoDialog from "@/components/git-repos/EditGitRepoDialog";
import { repoDisplayName } from "@/lib/utils";
import { apiErrorMessage } from "@/lib/api";

/**
 * Repositories tab body for the Software Projects page. The page's title row holds "New Repo"
 * and drives the create dialog through `createOpen`.
 */
export default function RepositoriesTab({
  createOpen,
  onCreateOpenChange,
}: {
  createOpen: boolean;
  onCreateOpenChange: (open: boolean) => void;
}) {
  const [page, setPage] = useState(0);
  const pagination: PaginationParams = { page, size: 20 };
  const { data: pageData, isLoading, isError, refetch } = useGitRepos(pagination);
  usePageClamp(pageData, setPage);
  const repos = pageData?.content;
  const status = listStatus({ isLoading, isError, data: pageData }, repos?.length === 0);

  const deleteGitRepo = useDeleteGitRepo();
  const [editingRepo, setEditingRepo] = useState<GitRepoResponse | null>(null);
  const [deletingRepo, setDeletingRepo] = useState<GitRepoResponse | null>(null);

  function handleDelete() {
    if (!deletingRepo) return;
    deleteGitRepo.mutate(deletingRepo.id, {
      onSuccess: () => setDeletingRepo(null),
    });
  }

  return (
    <div className="space-y-4">
      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead className="w-56">Repository</TableHead>
            <TableHead className="w-32">Branch</TableHead>
            <TableHead className="hidden w-48 md:table-cell">Test Command</TableHead>
            <TableHead className="hidden w-24 md:table-cell">Docker</TableHead>
            <TableHead className="hidden w-32 md:table-cell">Created</TableHead>
            <TableHead className="w-24" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading &&
            Array.from({ length: 3 }).map((_, i) => (
              <TableRow key={i}>
                <TableCell><Skeleton className="h-4 w-48" /></TableCell>
                <TableCell><Skeleton className="h-4 w-16" /></TableCell>
                <TableCell className="hidden md:table-cell"><Skeleton className="h-4 w-32" /></TableCell>
                <TableCell className="hidden md:table-cell"><Skeleton className="h-4 w-12" /></TableCell>
                <TableCell className="hidden md:table-cell"><Skeleton className="h-4 w-20" /></TableCell>
                <TableCell />
              </TableRow>
            ))}
          {repos?.map((r) => (
            <TableRow key={r.id}>
              <TableCell className="font-medium font-mono text-sm">
                <div className="min-w-0">
                  <TruncatedText>{repoDisplayName(r.url)}</TruncatedText>
                </div>
              </TableCell>
              <TableCell className="text-muted-foreground">{r.defaultBranch}</TableCell>
              <TableCell className="hidden text-muted-foreground font-mono text-sm md:table-cell">
                <TruncatedText>{r.testCommand ?? "—"}</TruncatedText>
              </TableCell>
              <TableCell className="hidden md:table-cell">
                {r.enableDocker ? (
                  <Badge className={STATUS_TONE_CLASSES.info.badge}>On</Badge>
                ) : (
                  <Badge variant="secondary">Off</Badge>
                )}
              </TableCell>
              <TableCell className="hidden text-muted-foreground md:table-cell">
                <RelativeTime date={r.createdAt} />
              </TableCell>
              <TableCell>
                <Authorized require="canAdmin">
                  <div className="flex gap-1">
                    <Button
                      data-testid="repo-edit-button"
                      aria-label={`Edit ${repoDisplayName(r.url)}`}
                      variant="ghost"
                      size="icon"
                      onClick={() => setEditingRepo(r)}
                    >
                      <Pencil aria-hidden className="size-4" />
                    </Button>
                    <Button
                      data-testid="repo-delete-button"
                      aria-label={`Delete ${repoDisplayName(r.url)}`}
                      variant="ghost"
                      size="icon"
                      onClick={() => setDeletingRepo(r)}
                    >
                      <Trash2 aria-hidden className="size-4" />
                    </Button>
                  </div>
                </Authorized>
              </TableCell>
            </TableRow>
          ))}
          {status === "error" && (
            <TableErrorRow colSpan={100} message="Failed to load git repos." onRetry={() => refetch()} />
          )}
          {status === "empty" && (
            <TableEmptyRow colSpan={100}>No git repos registered yet. Click "New Repo" to add one.</TableEmptyRow>
          )}
        </TableBody>
      </Table>

      {pageData && (
        <Pagination
          page={pageData.number}
          totalPages={pageData.totalPages}
          onPageChange={setPage}
        />
      )}

      <EditGitRepoDialog
        gitRepo={editingRepo}
        open={editingRepo !== null}
        onOpenChange={(open) => { if (!open) setEditingRepo(null); }}
      />

      <CreateGitRepoDialog open={createOpen} onOpenChange={onCreateOpenChange} />

      <ConfirmDialog
        open={deletingRepo !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeletingRepo(null);
            deleteGitRepo.reset();
          }
        }}
        title="Delete Git Repo"
        description={
          <>
            Are you sure you want to delete &ldquo;
            {deletingRepo ? repoDisplayName(deletingRepo.url) : ""}&rdquo;? Templates using this
            repo will lose their configuration.
          </>
        }
        confirmLabel="Delete"
        pendingLabel="Deleting..."
        pending={deleteGitRepo.isPending}
        error={
          deleteGitRepo.isError
            ? apiErrorMessage(deleteGitRepo.error, "Failed to delete git repo.")
            : null
        }
        onConfirm={handleDelete}
        confirmTestId="delete-git-repo-confirm"
      />
    </div>
  );
}
