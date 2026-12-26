import type { ReactNode } from "react";
import { Brand } from "@/components/layout/Brand";
import PageShell from "@/components/layout/PageShell";
import type { PageEnterMode } from "@/hooks/usePageEnter";

interface StandaloneFrameProps {
  children: ReactNode;
  /** Right of the brand, outside the sheet. */
  actions?: ReactNode;
  pageEnter: { "data-page-enter": PageEnterMode };
}

/** A screen outside the app frame: the brand row over one sheet. */
export default function StandaloneFrame({ children, actions, pageEnter }: StandaloneFrameProps) {
  return (
    // min-h-full, not the viewport: inside the app's column an injected banner above shares the screen with it.
    <div className="flex min-h-full flex-col bg-background text-foreground">
      <div className="flex h-[46px] shrink-0 items-center justify-between gap-3 px-3.5">
        <Brand />
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      <div className="px-2 pb-2">
        <main className="mx-auto w-full max-w-xl rounded-xl bg-card shadow-sheet">
          <PageShell spacing="relaxed" {...pageEnter}>
            {children}
          </PageShell>
        </main>
      </div>
    </div>
  );
}
