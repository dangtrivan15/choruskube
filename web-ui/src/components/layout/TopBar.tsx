import type { ReactNode } from "react";
import { Link } from "react-router";
import { ClipboardCheck, Menu, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import Logo from "@/components/Logo";
import OrgPill from "@/components/layout/OrgPill";
import AccountMenu from "@/components/layout/AccountMenu";
import ActivityFeedButton from "@/components/layout/ActivityFeedButton";
import ThemeToggle from "@/components/layout/ThemeToggle";
import { usePendingGatesCount } from "@/hooks/usePendingGates";
import { isMac } from "@/hooks/useKeyboardShortcuts";
import { NAV_MENU_ID, type NavMenuController } from "@/hooks/useNavMenu";

export interface TopBarProps {
  narrow: boolean;
  nav: Pick<NavMenuController, "pinned" | "triggerRef" | "triggerHandlers" | "togglePin">;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  onOpenPalette: () => void;
  onToggleFeed: () => void;
  /** The overlay NavMenu, rendered right after the menu button so Tab moves into it while it is open. */
  menu?: ReactNode;
}

export default function TopBar({
  narrow,
  nav,
  drawerOpen,
  onToggleDrawer,
  onOpenPalette,
  onToggleFeed,
  menu,
}: TopBarProps) {
  const { data: countData } = usePendingGatesCount();
  const pendingCount = countData?.count ?? 0;
  const mac = isMac();

  return (
    <header className="relative z-30 flex h-[46px] shrink-0 items-center gap-3 px-3.5">
      {narrow ? (
        <Button
          variant="ghost"
          size="icon"
          className="relative text-muted-foreground hover:text-foreground"
          data-testid="mobile-menu-button"
          aria-label="Open navigation menu"
          aria-expanded={drawerOpen}
          onClick={onToggleDrawer}
        >
          <Menu className="size-4" />
          {pendingCount > 0 && <MenuDot />}
        </Button>
      ) : (
        <Button
          ref={nav.triggerRef}
          variant="ghost"
          size="icon"
          className="relative text-muted-foreground hover:text-foreground"
          data-testid="frame-menu-button"
          aria-label="Pin navigation"
          aria-pressed={nav.pinned}
          aria-controls={NAV_MENU_ID}
          {...nav.triggerHandlers}
          onClick={nav.togglePin}
        >
          <Menu className="size-4" />
          {pendingCount > 0 && <MenuDot />}
        </Button>
      )}
      {menu}
      <span className="flex items-center gap-2">
        <Logo size={20} />
        <span className="hidden text-[14.5px] font-[650] tracking-tight sm:inline">ChorusKube</span>
      </span>
      {!narrow && <OrgPill />}
      {narrow ? (
        <Button
          variant="ghost"
          size="icon"
          className="text-muted-foreground hover:text-foreground"
          aria-label="Search or jump to…"
          onClick={onOpenPalette}
        >
          <Search className="size-4" />
        </Button>
      ) : (
        <Button
          variant="ghost"
          data-testid="frame-search"
          aria-keyshortcuts={mac ? "Meta+K" : "Control+K"}
          onClick={onOpenPalette}
          className="h-7 w-48 justify-between gap-4 rounded-full bg-wash px-3 text-xs font-normal text-muted-foreground hover:bg-wash-strong hover:text-foreground lg:w-64"
        >
          Search or jump to…
          <span aria-hidden className="font-mono text-[11px]">
            {mac ? "⌘K" : "Ctrl K"}
          </span>
        </Button>
      )}
      <div className="ml-auto flex items-center gap-1">
        {pendingCount > 0 && (
          <Badge
            variant="ghost"
            render={<Link to="/approvals" />}
            data-testid="approvals-chip"
            aria-label={`${pendingCount} awaiting approval`}
            className="h-6 gap-1.5 bg-tint-status-warning px-2.5 hover:bg-tint-strong-status-warning"
          >
            <ClipboardCheck aria-hidden />
            <span className="lg:hidden">{pendingCount}</span>
            <span className="hidden lg:inline">{pendingCount} awaiting approval</span>
          </Badge>
        )}
        <ActivityFeedButton onClick={onToggleFeed} />
        <ThemeToggle />
        <AccountMenu />
      </div>
    </header>
  );
}

// Light gold on base measures 2.05:1, so the dot is a redundant cue: the chip carries the words.
function MenuDot() {
  return (
    <span
      data-testid="frame-menu-dot"
      aria-hidden
      className="absolute right-1.5 top-1.5 size-2 rounded-full bg-status-warning"
    />
  );
}
