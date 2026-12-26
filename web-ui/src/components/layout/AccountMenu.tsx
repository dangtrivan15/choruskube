import { LogOut, UserRound } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { isAuthEnabled } from "@/lib/oidc";
import { cn } from "@/lib/utils";

function RoleBadge({
  kind,
  label,
  className,
  ...props
}: { kind: string | null; label: string } & React.ComponentProps<"span">) {
  return (
    <Badge
      variant={kind === "org-admin" ? "default" : kind === "operator" ? "secondary" : "outline"}
      className={cn("min-w-0 max-w-24 shrink", className)}
      {...props}
    >
      <span className="truncate">{label}</span>
    </Badge>
  );
}

export default function AccountMenu() {
  const { authenticated, username, logout, role } = useAuth();
  if (!authenticated || !username) return null;
  const roleLabel =
    isAuthEnabled() && role ? (role === "org-admin" ? "Admin" : role.charAt(0).toUpperCase() + role.slice(1)) : null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-testid="account-menu-trigger"
        aria-label={roleLabel ? `Account: ${username}, ${roleLabel}` : `Account: ${username}`}
        render={
          <Button
            variant="ghost"
            className="h-7 min-w-0 shrink gap-2 rounded-full bg-wash pl-3 pr-1 text-xs font-semibold hover:bg-wash-strong hover:text-foreground"
          />
        }
      >
        <span className="hidden max-w-32 truncate lg:inline">{username}</span>
        <UserRound className="size-4 lg:hidden" aria-hidden />
        {roleLabel && (
          // Below md the approvals chip plus a role badge push the account menu past a phone's edge.
          <RoleBadge
            data-testid="sidebar-role-badge"
            kind={role}
            label={roleLabel}
            className="hidden md:inline-flex"
          />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <div className="truncate px-1.5 py-1 text-xs text-muted-foreground">{username}</div>
        {roleLabel && (
          <div className="px-1.5 pb-1 md:hidden">
            <RoleBadge data-testid="account-menu-role" kind={role} label={roleLabel} className="md:hidden" />
          </div>
        )}
        <DropdownMenuItem title="Logout" onClick={logout}>
          <LogOut aria-hidden />
          Logout
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
