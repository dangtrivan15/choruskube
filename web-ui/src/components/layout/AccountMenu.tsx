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

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-testid="account-menu-trigger"
        aria-label={`Account: ${username}`}
        render={
          <Button
            variant="ghost"
            className="h-7 gap-2 rounded-full bg-wash pl-3 pr-1 text-xs font-semibold hover:bg-wash-strong hover:text-foreground"
          />
        }
      >
        <span className="hidden max-w-32 truncate lg:inline">{username}</span>
        <UserRound className="size-4 lg:hidden" aria-hidden />
        {isAuthEnabled() && role && (
          // R9 copy: role-badge mapping ported from Sidebar.tsx until Sidebar is deleted; keep one.
          <Badge
            data-testid="sidebar-role-badge"
            variant={role === "org-admin" ? "default" : role === "operator" ? "secondary" : "outline"}
            className="shrink-0"
          >
            {role === "org-admin" ? "Admin" : role.charAt(0).toUpperCase() + role.slice(1)}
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
