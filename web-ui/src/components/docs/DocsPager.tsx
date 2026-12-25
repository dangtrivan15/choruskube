import { Link } from "react-router";
import type { DocsIndexEntry } from "@/lib/types";

/** The docs before and after `slug`, in the index's order. */
export function DocsPager({ docs, slug }: { docs: readonly DocsIndexEntry[]; slug: string }) {
  const sorted = docs.slice().sort((a, b) => a.order - b.order);
  const i = sorted.findIndex((d) => d.slug === slug);
  if (i < 0) return null;
  const prev = sorted[i - 1];
  const next = sorted[i + 1];
  if (!prev && !next) return null;

  return (
    <nav
      aria-label="Previous and next documentation"
      data-testid="docs-pager"
      className="flex flex-wrap items-start justify-between gap-4 pt-4"
    >
      {prev ? (
        <Link to={`/docs/${prev.slug}`} rel="prev" data-testid="docs-pager-prev" className="group min-w-0 text-sm">
          <span className="block text-xs text-muted-foreground">Previous</span>{" "}
          <span className="font-medium text-primary group-hover:underline">{prev.title}</span>
        </Link>
      ) : (
        <span aria-hidden />
      )}
      {next && (
        <Link
          to={`/docs/${next.slug}`}
          rel="next"
          data-testid="docs-pager-next"
          className="group ml-auto min-w-0 text-right text-sm"
        >
          <span className="block text-xs text-muted-foreground">Next</span>{" "}
          <span className="font-medium text-primary group-hover:underline">{next.title}</span>
        </Link>
      )}
    </nav>
  );
}
