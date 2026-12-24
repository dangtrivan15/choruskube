import { ChevronsUpDown } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { login } from "@/lib/oidc";

/**
 * Copy of Sidebar.tsx; delete this or that one when Sidebar goes.
 * Silent-reauth helper for switching the active organization. Mirrors
 * `OrgPicker`'s handler so both paths have identical fallback behaviour when
 * the SSO session has expired. TODO(multi-org): factor into a shared helper
 * once a third caller appears.
 */
function switchActiveOrg(slug: string): void {
  void login({
    scope: `openid organization:${slug}`,
    redirectUri: window.location.href,
    silent: true,
  });
}

export default function OrgPill() {
  const { organizationSlug: slug, memberships } = useAuth();
  if (!slug) return null;

  if (memberships.length <= 1) {
    return (
      <span
        data-testid="sidebar-active-org"
        title={`Active organization: ${slug}`}
        className="min-w-0 max-w-40 truncate rounded-full bg-wash px-2.5 py-0.5 font-mono text-xs text-muted-foreground"
      >
        {slug}
      </span>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-testid="sidebar-org-switcher-trigger"
        title={`Active organization: ${slug} — click to switch`}
        render={
          <Button
            variant="ghost"
            size="sm"
            className="h-6 min-w-0 shrink max-w-48 gap-1 rounded-full bg-wash px-2.5 font-mono text-xs font-normal text-muted-foreground hover:bg-wash-strong hover:text-foreground"
          />
        }
      >
        <span data-testid="sidebar-active-org" className="truncate">
          {slug}
        </span>
        <ChevronsUpDown className="size-3" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent data-testid="sidebar-org-switcher-menu" align="start" className="w-56">
        <DropdownMenuRadioGroup
          value={slug}
          onValueChange={(v) => {
            // The radio group reports a click on the checked item too.
            if (v !== slug) switchActiveOrg(v);
          }}
        >
          {memberships.map((m) => (
            <DropdownMenuRadioItem
              key={m.id}
              value={m.slug}
              closeOnClick
              data-testid={`sidebar-org-switcher-item-${m.slug}`}
            >
              <span className="flex min-w-0 flex-col">
                <span className="truncate font-medium">{m.displayName}</span>
                <span className="truncate font-mono text-xs text-muted-foreground">{m.slug}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
