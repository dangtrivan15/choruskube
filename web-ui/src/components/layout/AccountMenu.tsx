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
          // Copy of the Sidebar.tsx role mapping; keep one.
          <Badge
            data-testid="sidebar-role-badge"
            variant={role === "org-admin" ? "default" : role === "operator" ? "secondary" : "outline"}
            className="min-w-0 max-w-24 shrink"
          >
            <span className="truncate">{roleLabel}</span>
          </Badge>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <div className="truncate px-1.5 py-1 text-xs text-muted-foreground">{username}</div>
        <DropdownMenuItem title="Logout" onClick={logout}>
          <LogOut aria-hidden />
          Logout
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
