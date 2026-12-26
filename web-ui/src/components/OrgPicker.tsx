import { ChevronRight } from "lucide-react";
import PageHeader from "@/components/layout/PageHeader";
import StandaloneFrame from "@/components/layout/StandaloneFrame";
import { ListRow } from "@/components/ui/ListRow";
import { usePageEnter } from "@/hooks/usePageEnter";
import { login } from "@/lib/oidc";
import type { OrgRef } from "@/lib/types";

/**
 * Rendered when the JWT carries no active organization but the user is a
 * member of 2+ organizations. Picking a row triggers a silent re-auth with
 * `scope=openid organization:<slug>` so the OIDC provider can issue a new token with the
 * requested active org. Falls back to an interactive login when the silent
 * re-auth fails (e.g., the SSO session has expired).
 */
export function OrgPicker({ memberships }: { memberships: OrgRef[] }) {
  const pageEnter = usePageEnter(true);

  const pick = (m: OrgRef) => {
    void login({
      scope: `openid organization:${m.slug}`,
      redirectUri: window.location.href,
      silent: true,
    });
  };

  return (
    <StandaloneFrame pageEnter={pageEnter}>
      <div className="space-y-2">
        <PageHeader title="Choose your workspace" enterIndex={0} />
        <p className="text-sm text-muted-foreground">You&apos;re a member of more than one organization.</p>
      </div>
      <ul className="flex flex-col gap-1">
        {memberships.map((m) => (
          <li key={m.id}>
            <ListRow
              render={<button type="button" />}
              onClick={() => pick(m)}
              data-testid={`org-picker-${m.slug}`}
              className="w-full text-left"
            >
              <span className="flex min-w-0 flex-col">
                <span className="font-medium break-words">{m.displayName}</span>
                <span className="font-mono text-xs break-all text-muted-foreground">{m.slug}</span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </ListRow>
          </li>
        ))}
      </ul>
    </StandaloneFrame>
  );
}
