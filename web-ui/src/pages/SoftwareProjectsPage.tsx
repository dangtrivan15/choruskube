import { useState } from "react";
import { Plus } from "lucide-react";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import RepositoriesTab from "@/components/software-projects/RepositoriesTab";
import RepoGroupsTab from "@/components/repo-groups/RepoGroupsTab";
import Authorized from "@/components/Authorized";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { usePageEnter } from "@/hooks/usePageEnter";
import { enterStyle } from "@/lib/motion";

type SoftwareProjectsTab = "repo-groups" | "repositories";

/**
 * Top-level page for the Software Projects area, with "Repo Groups" and "Repositories" tabs.
 * The title row holds the active tab's create action; each tab body owns its dialog.
 *
 * The route URL stays /git-repos; the navigation label is the user-facing entry point.
 */
export default function SoftwareProjectsPage() {
  const [tab, setTab] = useState<SoftwareProjectsTab>("repo-groups");
  const [creating, setCreating] = useState<SoftwareProjectsTab | null>(null);
  // Each tab loads its own data inside its body, so the enter settles on mount.
  const pageEnter = usePageEnter(true);

  return (
    <PageShell {...pageEnter}>
      <PageHeader title="Software Projects" enterIndex={0}>
        <Authorized require="canOperate">
          <Button onClick={() => setCreating(tab)}>
            <Plus aria-hidden className="size-4" />
            {tab === "repo-groups" ? "New Group" : "New Repo"}
          </Button>
        </Authorized>
      </PageHeader>

      <Tabs
        value={tab}
        onValueChange={(v) => setTab(v as SoftwareProjectsTab)}
        className="motion-enter"
        style={enterStyle(1)}
      >
        <TabsList>
          <TabsTrigger value="repo-groups">Repo Groups</TabsTrigger>
          <TabsTrigger value="repositories">Repositories</TabsTrigger>
        </TabsList>
        <TabsContent value="repo-groups">
          <RepoGroupsTab
            createOpen={creating === "repo-groups"}
            onCreateOpenChange={(o) => setCreating(o ? "repo-groups" : null)}
          />
        </TabsContent>
        <TabsContent value="repositories">
          <RepositoriesTab
            createOpen={creating === "repositories"}
            onCreateOpenChange={(o) => setCreating(o ? "repositories" : null)}
          />
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}
