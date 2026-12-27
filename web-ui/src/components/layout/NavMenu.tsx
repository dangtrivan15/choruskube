import type { CSSProperties, ReactNode } from "react";
import { NavLink } from "react-router";
import { Play, ClipboardCheck, Map, BarChart3, GitBranch, BookOpen, Bot } from "lucide-react";
import { usePendingGatesCount } from "@/hooks/usePendingGates";
import { NAV_MENU_ID, type NavMenuController } from "@/hooks/useNavMenu";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/components/AuthProvider";
import { useExtensions } from "@/ExtensionsContext";
import { cn } from "@/lib/utils";
import type { NavItem } from "@/extensions";

// Core nav items only. Injected extensions contribute their own nav items via
// AppExtensions.navItems — core does not name or gate them.
const coreNavItems: NavItem[] = [
  { to: "/analytics", label: "Analytics", icon: BarChart3, shortcutHint: "g n" },
  { to: "/roadmap", label: "Roadmap", icon: Map, shortcutHint: "g m" },
  { to: "/approvals", label: "Approvals", icon: ClipboardCheck, showBadge: true, shortcutHint: "g a" },
  { to: "/runs", label: "Runs", icon: Play, shortcutHint: "g r" },
  { to: "/git-repos", label: "Software Projects", icon: GitBranch, shortcutHint: "g g" },
  { to: "/docs", label: "Documentation", icon: BookOpen, shortcutHint: "g d" },
  { to: "/autopilot", label: "Autopilot", icon: Bot, shortcutHint: "g p" },
];

export type NavMenuVariant = "overlay" | "rail" | "drawer";

export interface NavMenuProps {
  variant: NavMenuVariant;
  /** Overlay only. */
  open?: boolean;
  /** Overlay only. */
  instant?: boolean;
  /** Overlay only. */
  handlers?: NavMenuController["menuHandlers"];
  /** Overlay only: a tap, or any activation on a device that cannot hover, opened it, so it offers the pin, and keeps offering it while it closes. */
  openedByTap?: boolean;
  /** Overlay only: what "Pin menu" does. */
  onPin?: () => void;
  /** Rail only: docked and live (the default), or collapsed to nothing and inert. */
  pinned?: boolean;
  /** The drawer puts the org pill here. */
  header?: ReactNode;
  onNavigate?: () => void;
}

const VARIANT_CLASS: Record<NavMenuVariant, string> = {
  overlay:
    "absolute left-2 top-full z-40 w-[210px] rounded-xl bg-popover p-2 text-popover-foreground shadow-overlay motion-nav max-h-[calc(100dvh-3.5rem)] overflow-y-auto",
  rail: "shrink-0 overflow-hidden motion-rail",
  drawer: "flex h-full flex-col overflow-y-auto p-3",
};

export default function NavMenu({
  variant,
  open = false,
  instant = false,
  handlers,
  openedByTap = false,
  onPin,
  pinned = true,
  header,
  onNavigate,
}: NavMenuProps) {
  const { data: countData } = usePendingGatesCount();
  const pendingCount = countData?.count ?? 0;
  const { actingAsPlatformAdmin, organizationId } = useAuth();
  const { navItems: injectedNavItems, showSaaSNudge } = useExtensions();

  // Each item's target is a string, or a function of
  // runtime context for per-org links; items whose target is unset are dropped.
  const navCtx = { organizationId };
  const visibleItems = [...coreNavItems, ...(injectedNavItems ?? [])]
    .filter((item) => !item.platformAdminOnly || actingAsPlatformAdmin)
    .map((item) => ({ item, href: typeof item.to === "function" ? item.to(navCtx) : item.to }))
    .filter((entry): entry is { item: NavItem; href: string } => entry.href != null);

  const overlay = variant === "overlay";
  const rail = variant === "rail";
  const docked = !overlay;
  // The collapsed rail stays mounted, so the id and every test id belong to whichever nav is live.
  const live = rail ? pinned : true;

  const body = (
    <>
      {header && <div className="mb-3 flex">{header}</div>}
      <ul className="flex flex-col gap-0.5">
        {visibleItems.map(({ item: { label, icon: Icon, showBadge, shortcutHint, testId }, href }, index) => {
          const showCount = showBadge && pendingCount > 0;
          return (
            <li key={href}>
              <NavLink
                to={href}
                data-slot="nav-item"
                style={{ "--nav-i": index } as CSSProperties}
                data-testid={live ? (testId ?? `nav-${label.toLowerCase()}`) : undefined}
                onClick={() => onNavigate?.()}
                className={({ isActive }) =>
                  cn(
                    "flex items-center gap-2.5 rounded-md px-2.5 text-sm",
                    variant === "drawer" ? "py-2.5" : "py-1.5",
                    isActive
                      ? "bg-ring/12 font-semibold text-foreground shadow-[inset_2px_0_0_var(--ring)]"
                      : "font-medium text-muted-foreground hover:bg-wash hover:text-foreground",
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <Icon className="size-4" />
                    {label}
                    {showCount && (
                      <span
                        data-testid={live ? "nav-approvals-badge" : undefined}
                        className="ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-tint-status-warning px-1.5 text-[11px] font-semibold text-foreground"
                      >
                        {pendingCount}
                      </span>
                    )}
                    {shortcutHint && !showCount && variant !== "drawer" && (
                      <span
                        aria-hidden
                        className={cn(
                          "ml-auto font-mono text-[11px]",
                          isActive ? "text-foreground" : "text-muted-foreground",
                        )}
                      >
                        {shortcutHint}
                      </span>
                    )}
                  </>
                )}
              </NavLink>
            </li>
          );
        })}
      </ul>
      {(showSaaSNudge ?? true) && (
        <a
          data-testid={live ? "sidebar-saas-nudge" : undefined}
          href="https://choruskube.com/?utm_source=oss&utm_medium=webui&utm_campaign=sidebar-nudge"
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => onNavigate?.()}
          className={cn(
            "mt-2 block rounded-md px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground",
            docked && "mt-auto",
          )}
        >
          Need multi-user + K8s? Try ChorusKube Cloud →
        </a>
      )}
      {overlay && openedByTap && (
        <Button type="button" variant="ghost" size="sm" className="mt-1 w-full justify-start" onClick={onPin}>
          Pin menu
        </Button>
      )}
    </>
  );

  return (
    <nav
      id={live ? NAV_MENU_ID : undefined}
      data-testid={live ? "app-nav" : "app-nav-rail"}
      aria-label="Main"
      aria-hidden={rail && !pinned ? true : undefined}
      data-variant={variant}
      data-open={overlay && open ? "" : undefined}
      data-instant={overlay && instant ? "" : undefined}
      data-pinned={rail && pinned ? "" : undefined}
      inert={overlay ? !open : rail && !pinned}
      className={VARIANT_CLASS[variant]}
      {...(overlay ? handlers : undefined)}
    >
      {rail ? <div className="flex h-full w-[210px] flex-col overflow-y-auto px-2 pb-2">{body}</div> : body}
    </nav>
  );
}
