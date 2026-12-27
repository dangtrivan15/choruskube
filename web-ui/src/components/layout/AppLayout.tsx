import { useState, useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { Outlet, useLocation, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import TopBar from "./TopBar";
import NavMenu from "./NavMenu";
import OrgPill from "./OrgPill";
import ActivityFeedPanel from "./ActivityFeedPanel";
import MobileDrawer from "./MobileDrawer";
import CommandPalette from "./CommandPalette";
import ShortcutsHelpDialog from "./ShortcutsHelpDialog";
import { cn } from "@/lib/utils";
import { useTheme } from "@/hooks/useTheme";
import { useMobileBreakpoint } from "@/hooks/useMobileBreakpoint";
import { useSidebarDrawer } from "@/hooks/useSidebarDrawer";
import { useNavMenu } from "@/hooks/useNavMenu";
import { usePendingGatesSubscription } from "@/hooks/usePendingGatesSubscription";
import {
  useKeyboardShortcuts,
  type KeyboardShortcutHandlers,
} from "@/hooks/useKeyboardShortcuts";
import { MainLayoutProvider } from "./MainLayoutContext";
import { useAuth } from "@/components/AuthProvider";
import { useExtensions } from "@/ExtensionsContext";
import type { Command } from "@/lib/commands";
import type { RunSummary, PageResponse } from "@/lib/types";

export default function AppLayout() {
  const narrow = useMobileBreakpoint();
  const drawer = useSidebarDrawer();
  const nav = useNavMenu();
  // One subscription for the whole app, not one per page.
  usePendingGatesSubscription();

  const navigate = useNavigate();
  const { toggle: toggleTheme } = useTheme();
  const queryClient = useQueryClient();
  const { organizationId, actingAsPlatformAdmin } = useAuth();
  const { keyboardSequences } = useExtensions();

  // Dialog state — mutually exclusive (palette & shortcuts)
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [feedOpen, setFeedOpen] = useState(false);
  const [fullBleed, setFullBleed] = useState(false);
  const mainLayoutValue = useMemo(() => ({ setFullBleed }), []);

  // The sheet scrolls, not the window, so no router scroll restoration reaches it: each path starts at
  // the top, while a query-string change alone keeps the place. A layout effect never paints scrolled.
  const { pathname } = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [pathname]);

  const openPalette = useCallback(() => {
    setShortcutsOpen(false);
    setPaletteOpen(true);
  }, []);

  const openShortcuts = useCallback(() => {
    setPaletteOpen(false);
    setShortcutsOpen(true);
  }, []);

  const extraSequences = useMemo(() => {
    if (!keyboardSequences) return undefined;
    const ctx = { navigate, organizationId, actingAsPlatformAdmin };
    return Object.fromEntries(
      Object.entries(keyboardSequences).map(([seq, fn]) => [seq, () => fn(ctx)])
    );
  }, [keyboardSequences, navigate, organizationId, actingAsPlatformAdmin]);

  // Keyboard shortcut handlers
  const shortcutHandlers: KeyboardShortcutHandlers = useMemo(
    () => ({
      onCommandPalette: openPalette,
      onNavigate: (path: string) => navigate(path),
      onToggleTheme: toggleTheme,
      onShortcutsHelp: openShortcuts,
      extraSequences,
    }),
    [openPalette, openShortcuts, navigate, toggleTheme, extraSequences]
  );

  useKeyboardShortcuts(shortcutHandlers);

  // Get cached runs for the command palette (no extra fetch).
  // The list query key is ["runs", status, name, pagination] and stores
  // PageResponse<RunSummary>, so we prefix-match and unwrap .content.
  const cachedRuns = useMemo(() => {
    const entries = queryClient.getQueriesData<PageResponse<RunSummary>>({
      queryKey: ["runs"],
    });
    for (const [, data] of entries) {
      if (data && Array.isArray(data.content) && data.content.length > 0) {
        return data.content;
      }
    }
    return undefined;
  }, [queryClient, paletteOpen]); // eslint-disable-line react-hooks/exhaustive-deps -- re-read cache when palette opens

  // Execute a command from the palette
  const handleExecute = useCallback(
    (command: Command) => {
      // Commands carrying an explicit resolvePath (e.g. injected per-org links) win over the
      // nav:X → /X convention, so paths that don't follow it don't fall through and 404.
      if (command.resolvePath) {
        const path = command.resolvePath({ organizationId, actingAsPlatformAdmin });
        if (path) navigate(path);
      } else if (command.id.startsWith("nav:")) {
        // Convention: nav:X → /X  (e.g. nav:runs → /runs)
        navigate(`/${command.id.slice(4)}`);
      } else if (command.id.startsWith("run:")) {
        navigate(`/runs/${command.id.slice(4)}`);
      } else if (command.id === "action:toggle-theme") {
        toggleTheme();
      } else if (command.id === "action:command-palette") {
        openPalette();
      } else if (command.id === "action:shortcuts-help") {
        openShortcuts();
      }
    },
    [navigate, toggleTheme, openPalette, openShortcuts, organizationId, actingAsPlatformAdmin]
  );

  return (
    <div className="relative flex h-full flex-col bg-background text-foreground">
      <TopBar
        narrow={narrow}
        nav={nav}
        drawerOpen={drawer.isOpen}
        onToggleDrawer={drawer.toggle}
        onOpenPalette={openPalette}
        onToggleFeed={() => setFeedOpen((o) => !o)}
        menu={
          !narrow && !nav.pinned ? (
            <NavMenu
              variant="overlay"
              open={nav.open}
              instant={nav.instant}
              handlers={nav.menuHandlers}
              openedByTap={nav.openedByTap}
              onPin={nav.pinFromMenu}
              onNavigate={nav.close}
            />
          ) : undefined
        }
      />
      {narrow && (
        <MobileDrawer
          open={drawer.isOpen}
          onOpenChange={(open) => {
            if (!open) drawer.close();
          }}
        >
          <NavMenu variant="drawer" header={<OrgPill />} onNavigate={drawer.close} />
        </MobileDrawer>
      )}
      <ActivityFeedPanel open={feedOpen} onClose={() => setFeedOpen(false)} />
      <MainLayoutProvider value={mainLayoutValue}>
        <div className="flex min-h-0 flex-1">
          {!narrow && <NavMenu variant="rail" pinned={nav.pinned} />}
          <main
            ref={mainRef}
            className={cn(
              "relative mb-2 min-h-0 min-w-0 flex-1 rounded-xl bg-card shadow-sheet",
              "mx-2",
              fullBleed ? "overflow-hidden" : "overflow-auto",
            )}
          >
            <Outlet />
          </main>
        </div>
      </MainLayoutProvider>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        onExecute={handleExecute}
        runs={cachedRuns}
      />
      <ShortcutsHelpDialog
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
      />
    </div>
  );
}
