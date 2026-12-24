import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import RepositoriesTab from "@/components/software-projects/RepositoriesTab";
import RepoGroupsTab from "@/components/repo-groups/RepoGroupsTab";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/**
 * Top-level page for the Software Projects area. Hosts two sub-tabs:
 * "Repo Groups" and "Repositories" (the
 * pre-existing GitRepoListPage content extracted into RepositoriesTab).
 *
 * Note: the route URL stays /git-repos for now — the full route rename
 * is deferred. The navigation menu label is the user-facing entry point.
 */
export default function SoftwareProjectsPage() {
  return (
    <PageShell>
      <PageHeader title="Software Projects" />

      <Tabs defaultValue="repo-groups">
        <TabsList>
          <TabsTrigger value="repo-groups">Repo Groups</TabsTrigger>
          <TabsTrigger value="repositories">Repositories</TabsTrigger>
        </TabsList>
        <TabsContent value="repo-groups">
          <RepoGroupsTab />
        </TabsContent>
        <TabsContent value="repositories">
          <RepositoriesTab />
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}
