import { Link, useParams } from "react-router";
import { BookOpen } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ListState, listStatus } from "@/components/ui/ListState";
import MarkdownViewer from "@/components/ui/MarkdownViewer";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import { DocsPager } from "@/components/docs/DocsPager";
import { useDocsList, useDocsPage } from "@/hooks/useDocs";
import { usePageEnter } from "@/hooks/usePageEnter";
import { enterStyle } from "@/lib/motion";

function DocsListView() {
  const { data: docs, isLoading, isError, refetch } = useDocsList();

  const sorted = (docs ?? []).slice().sort((a, b) => a.order - b.order);
  const status = listStatus({ isLoading, isError, data: docs }, sorted.length === 0);
  const pageEnter = usePageEnter(status !== "loading");

  return (
    <PageShell width="narrow" {...pageEnter}>
      <PageHeader data-testid="docs-heading" title="Documentation" enterIndex={0} />
      <ListState
        status={status}
        loading={
          <div className="space-y-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        }
        error="Failed to load documentation. Please try again."
        onRetry={() => refetch()}
        empty={{ title: "No documentation pages found." }}
      >
        <ul className="space-y-2">
          {sorted.map((doc, i) => (
            <li key={doc.slug} className="motion-enter" style={enterStyle(1 + i)}>
              <Card
                interactive
                render={<Link to={`/docs/${doc.slug}`} />}
                data-testid="docs-list-item"
                className="flex items-start gap-3 p-4 text-sm font-medium"
              >
                <BookOpen aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <div>
                  <span>{doc.title}</span>
                  {doc.description && (
                    <p data-testid="docs-list-item-description" className="mt-0.5 text-xs font-normal text-muted-foreground">{doc.description}</p>
                  )}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      </ListState>
    </PageShell>
  );
}

function DocsPageView({ slug }: { slug: string }) {
  const page = useDocsPage(slug);
  const index = useDocsList();
  const entry = index.data?.find((d) => d.slug === slug);

  // The query reads a 404 as null; an errored query with no data is a failed load.
  const missing = !page.isLoading && !page.isError && page.data == null;
  const status = listStatus({ isLoading: page.isLoading, isError: page.isError, data: page.data }, false);
  const pageEnter = usePageEnter(status !== "loading");

  const crumb = (
    <nav aria-label="Documentation">
      <Link to="/docs" data-testid="docs-breadcrumb" className="text-primary hover:underline">
        Documentation
      </Link>
    </nav>
  );
  const title = page.data?.title ?? entry?.title;
  const failedUntitled = status === "error" && !title;

  return (
    <PageShell width="narrow" {...pageEnter}>
      {missing ? (
        <PageHeader
          title="Documentation page not found"
          data-testid="docs-not-found"
          breadcrumb={crumb}
          enterIndex={0}
        />
      ) : title || failedUntitled ? (
        <>
          <PageHeader
            title={title ?? "Documentation"}
            data-testid="docs-page-title"
            breadcrumb={crumb}
            enterIndex={0}
          />
          <ListState
            status={status}
            loading={<DocSkeleton />}
            error="Failed to load documentation page. Please try again."
            errorTestId="docs-load-error"
            onRetry={() => page.refetch()}
          >
            {page.data && (
              <>
                <div data-testid="docs-page-content" className="motion-enter" style={enterStyle(1)}>
                  <MarkdownViewer content={page.data.content} variant="prose" topHeadingLevel={2} linkBase="/docs" />
                </div>
                {index.data && <DocsPager docs={index.data} slug={slug} />}
              </>
            )}
          </ListState>
        </>
      ) : (
        <div className="space-y-2">
          <Skeleton className="h-8 w-1/2" />
          <DocSkeleton />
        </div>
      )}
    </PageShell>
  );
}

function DocSkeleton() {
  return (
    <div className="space-y-2">
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-3/4" />
    </div>
  );
}

export default function DocsPage() {
  const { slug } = useParams<{ slug?: string }>();

  return slug ? <DocsPageView key={slug} slug={slug} /> : <DocsListView />;
}
