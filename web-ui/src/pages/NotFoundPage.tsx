import { Link, useLocation } from "react-router";
import PageHeader from "@/components/layout/PageHeader";
import PageShell from "@/components/layout/PageShell";
import { usePageEnter } from "@/hooks/usePageEnter";
import { enterStyle } from "@/lib/motion";

export default function NotFoundPage() {
  const { pathname } = useLocation();
  const pageEnter = usePageEnter(true);

  return (
    <PageShell {...pageEnter}>
      <PageHeader
        title="Page not found"
        data-testid="not-found-heading"
        enterIndex={0}
        meta={
          <span data-testid="not-found-path">
            There is no page at{" "}
            <code className="font-mono break-all text-foreground">{pathname}</code>.
          </span>
        }
      />
      <p className="motion-enter text-sm" style={enterStyle(1)}>
        <Link to="/runs" data-testid="not-found-runs-link" className="text-primary underline underline-offset-2">
          Go to Runs
        </Link>
      </p>
    </PageShell>
  );
}
