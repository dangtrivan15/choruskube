import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useState } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Link, MemoryRouter, Route, Routes, useLocation } from "react-router";
import AppLayout from "@/components/layout/AppLayout";
import { useFullBleedMain } from "@/components/layout/MainLayoutContext";
import { ActivityFeedProvider } from "@/hooks/useActivityFeed";
import { NAV_CLOSE_DELAY_MS } from "@/hooks/useNavMenu";
import { NO_HOVER_QUERY } from "@/hooks/useMediaQuery";
import type { RunSummary, PageResponse } from "@/lib/types";

// ---------------------------------------------------------------------------
// Mocks — prevent real network/websocket calls from child components
// ---------------------------------------------------------------------------

vi.mock("@/hooks/usePendingGates", () => ({
  usePendingGatesCount: vi.fn().mockReturnValue({ data: { count: 0 } }),
}));

const mockPendingGatesSubscription = vi.fn();
vi.mock("@/hooks/usePendingGatesSubscription", () => ({
  usePendingGatesSubscription: () => mockPendingGatesSubscription(),
}));

vi.mock("@/components/AuthProvider", () => ({
  useAuth: () => ({
    authenticated: true,
    organizationId: "org-1",
    organizationSlug: "acme-corp",
    memberships: [{ id: "org-1", slug: "acme-corp", displayName: "Acme Corp" }],
    actingAsPlatformAdmin: false,
  }),
}));

const mockUseMobileBreakpoint = vi.fn().mockReturnValue(false);
vi.mock("@/hooks/useMobileBreakpoint", () => ({
  useMobileBreakpoint: () => mockUseMobileBreakpoint(),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { retry: false },
    },
  });
}

function renderAppLayout(queryClient: QueryClient, extraRoute?: React.ReactNode) {
  return render(
    <QueryClientProvider client={queryClient}>
      <ActivityFeedProvider>
        <MemoryRouter initialEntries={["/runs"]}>
          <Routes>
            <Route element={<AppLayout />}>
              <Route path="/runs" element={extraRoute ?? <div>Runs Page</div>} />
              <Route path="/runs/:runId" element={<div>Run Page</div>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </ActivityFeedProvider>
    </QueryClientProvider>
  );
}

/** A minimal full-bleed page, toggleable so a test can unmount it mid-test. */
function FullBleedChild() {
  useFullBleedMain();
  return <div data-testid="full-bleed-child">Full bleed</div>;
}

function ToggleableFullBleedPage() {
  const [mounted, setMounted] = useState(true);
  return (
    <div>
      <button onClick={() => setMounted(false)}>Unmount</button>
      {mounted && <FullBleedChild />}
    </div>
  );
}

function LinkingPage() {
  const { search } = useLocation();
  return (
    <div>
      <Link to="/runs/r1">Open run</Link>
      <Link to="/runs?node=n1">Select node</Link>
      <span data-testid="search">{search}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("AppLayout", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = createQueryClient();
    vi.clearAllMocks();
    localStorage.clear();
    // The wide-tier tests assume unpinned; they must not ride on the default.
    localStorage.setItem("nav-pinned", "false");
    mockUseMobileBreakpoint.mockReset();
    mockUseMobileBreakpoint.mockReturnValue(false);
  });

  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  /** A device whose primary input cannot hover: only NO_HOVER_QUERY matches. */
  function stubNoHover(matches: boolean) {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: matches && query === NO_HOVER_QUERY,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
        onchange: null,
      })),
    );
  }

  describe("on a device that cannot hover", () => {
    beforeEach(() => stubNoHover(true));

    it("on a device that cannot hover, ☰ is a collapsed menu button", () => {
      renderAppLayout(queryClient);
      const trigger = screen.getByTestId("frame-menu-button");
      expect(trigger).toBe(screen.getByRole("button", { name: "Open navigation menu" }));
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      expect(trigger).not.toHaveAttribute("aria-pressed");
    });

    it("on a device that cannot hover, Enter on ☰ opens the menu and does not pin", () => {
      renderAppLayout(queryClient);
      const trigger = screen.getByTestId("frame-menu-button");
      fireEvent.click(trigger, { detail: 0 });
      expect(localStorage.getItem("nav-pinned")).not.toBe("true");
      expect(screen.getByTestId("app-nav")).toHaveAttribute("data-open");
      expect(trigger).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByRole("button", { name: "Pin menu" })).toBeInTheDocument();
    });

    it("on a device that cannot hover, a click with no pointerdown opens the menu", () => {
      renderAppLayout(queryClient);
      const trigger = screen.getByTestId("frame-menu-button");
      fireEvent.click(trigger, { detail: 1 });
      expect(localStorage.getItem("nav-pinned")).not.toBe("true");
      expect(screen.getByTestId("app-nav")).toHaveAttribute("data-open");
      expect(trigger).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByRole("button", { name: "Pin menu" })).toBeInTheDocument();
    });

    it("on a device that cannot hover, a pinned ☰ is the pin toggle and unpins", async () => {
      const user = userEvent.setup();
      renderAppLayout(queryClient);
      const trigger = screen.getByTestId("frame-menu-button");
      fireEvent.click(trigger, { detail: 0 });
      await user.click(screen.getByRole("button", { name: "Pin menu" }));
      expect(trigger).toBe(screen.getByRole("button", { name: "Pin navigation" }));
      expect(trigger).toHaveAttribute("aria-pressed", "true");
      expect(trigger).not.toHaveAttribute("aria-expanded");
      fireEvent.click(trigger, { detail: 0 });
      expect(localStorage.getItem("nav-pinned")).toBe("false");
      expect(trigger).toBe(screen.getByRole("button", { name: "Open navigation menu" }));
      expect(trigger).toHaveAttribute("aria-expanded", "false");
    });

    describe("with a mouse resting on ☰", () => {
      beforeEach(() => vi.useFakeTimers());
      afterEach(() => vi.useRealTimers());

      function mouseClick(trigger: HTMLElement) {
        fireEvent.pointerDown(trigger, { pointerType: "mouse" });
        fireEvent.click(trigger, { detail: 1 });
      }

      it("a mouse resting on ☰: the first click keeps the menu open, the second closes it and it stays closed", () => {
        renderAppLayout(queryClient);
        const trigger = screen.getByTestId("frame-menu-button");
        fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
        expect(screen.getByTestId("app-nav")).toHaveAttribute("data-open");
        mouseClick(trigger);
        expect(screen.getByTestId("app-nav")).toHaveAttribute("data-open");
        expect(screen.getByRole("button", { name: "Pin menu" })).toBeInTheDocument();
        mouseClick(trigger);
        expect(screen.getByTestId("app-nav")).not.toHaveAttribute("data-open");
        act(() => {
          vi.advanceTimersByTime(NAV_CLOSE_DELAY_MS * 2);
        });
        expect(screen.getByTestId("app-nav")).not.toHaveAttribute("data-open");
      });

      it("after a closing click, leaving and re-entering opens it by hover again", () => {
        renderAppLayout(queryClient);
        const trigger = screen.getByTestId("frame-menu-button");
        fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
        mouseClick(trigger);
        mouseClick(trigger);
        expect(screen.getByTestId("app-nav")).not.toHaveAttribute("data-open");
        fireEvent.pointerLeave(trigger, { pointerType: "mouse" });
        act(() => {
          vi.advanceTimersByTime(NAV_CLOSE_DELAY_MS * 2);
        });
        fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
        expect(screen.getByTestId("app-nav")).toHaveAttribute("data-open");
      });
    });
  });

  it("on a device that can hover, ☰ is unchanged", () => {
    stubNoHover(false);
    renderAppLayout(queryClient);
    const trigger = screen.getByTestId("frame-menu-button");
    expect(trigger).toBe(screen.getByRole("button", { name: "Pin navigation" }));
    expect(trigger).toHaveAttribute("aria-pressed", "false");
    expect(trigger).not.toHaveAttribute("aria-expanded");
    fireEvent.click(trigger, { detail: 0 });
    expect(localStorage.getItem("nav-pinned")).toBe("true");
  });

  it("renders the frame and the page", () => {
    renderAppLayout(queryClient);
    expect(screen.getByText("ChorusKube")).toBeInTheDocument();
    expect(screen.getByText("Runs Page")).toBeInTheDocument();
  });

  it("the frame has no h1 of its own", () => {
    renderAppLayout(queryClient);
    expect(screen.queryAllByRole("heading", { level: 1 })).toEqual([]);
    expect(screen.getByText("ChorusKube")).toBeInTheDocument();
  });

  it("wide: one closed overlay menu in the bar, beside a collapsed rail that nobody can reach", () => {
    renderAppLayout(queryClient);
    expect(screen.getByTestId("frame-menu-button")).toBeInTheDocument();
    expect(screen.queryByTestId("mobile-menu-button")).not.toBeInTheDocument();
    const nav = screen.getByTestId("app-nav");
    expect(nav).toHaveAttribute("data-variant", "overlay");
    expect(nav).not.toHaveAttribute("data-open");
    expect(nav).toHaveAttribute("inert");
    expect(screen.queryAllByTestId("nav-runs")).toHaveLength(1);
    expect(document.querySelectorAll("#app-nav")).toHaveLength(1);
    const rails = document.querySelectorAll('[data-variant="rail"]');
    expect(rails).toHaveLength(1);
    expect(rails[0]).toHaveAttribute("inert");
    expect(rails[0]).toHaveAttribute("aria-hidden", "true");
  });

  it("a touch tap opens the overlay with a Pin menu button that docks the rail", async () => {
    const user = userEvent.setup();
    renderAppLayout(queryClient);
    const button = screen.getByTestId("frame-menu-button");
    fireEvent.pointerDown(button, { pointerType: "touch" });
    fireEvent.click(button, { detail: 1 });
    const overlay = screen.getByTestId("app-nav");
    expect(overlay).toHaveAttribute("data-open");
    expect(overlay).not.toHaveAttribute("data-instant");
    expect(localStorage.getItem("nav-pinned")).toBe("false");
    await user.click(screen.getByRole("button", { name: "Pin menu" }));
    expect(localStorage.getItem("nav-pinned")).toBe("true");
    expect(document.querySelectorAll('[data-variant="rail"]')).toHaveLength(1);
    expect(screen.getByTestId("app-nav")).toHaveAttribute("data-variant", "rail");
    expect(button).toHaveFocus();
  });

  it("the Pin menu button stays in the closing overlay after an outside tap", () => {
    renderAppLayout(queryClient);
    const button = screen.getByTestId("frame-menu-button");
    fireEvent.pointerDown(button, { pointerType: "touch" });
    fireEvent.click(button, { detail: 1 });
    fireEvent.pointerDown(document.body, { pointerType: "touch" });
    const overlay = screen.getByTestId("app-nav");
    expect(overlay).not.toHaveAttribute("data-open");
    expect(screen.getByRole("button", { name: "Pin menu", hidden: true })).toBeInTheDocument();
  });

  it("hovering the menu button opens the menu", async () => {
    const user = userEvent.setup();
    renderAppLayout(queryClient);
    await user.hover(screen.getByTestId("frame-menu-button"));
    expect(screen.getByTestId("app-nav")).toHaveAttribute("data-open");
  });

  it("clicking the menu button docks the rail, which is the only live nav, and the pin survives a remount", async () => {
    const user = userEvent.setup();
    const first = renderAppLayout(queryClient);
    const main = screen.getByText("Runs Page").closest("main");
    expect(main).toHaveClass("mx-2");
    await user.click(screen.getByTestId("frame-menu-button"));
    const rail = screen.getByTestId("app-nav");
    expect(rail).toHaveAttribute("data-variant", "rail");
    expect(rail).toHaveAttribute("data-pinned");
    expect(rail).not.toHaveAttribute("inert");
    expect(document.querySelectorAll("#app-nav")).toHaveLength(1);
    expect(document.querySelectorAll('[data-variant="rail"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-variant="overlay"]')).toHaveLength(0);
    expect(main).toHaveClass("mx-2");
    expect(localStorage.getItem("nav-pinned")).toBe("true");
    first.unmount();
    renderAppLayout(queryClient);
    expect(screen.getByTestId("app-nav")).toHaveAttribute("data-variant", "rail");
  });

  it("a click inside the open overlay closes it at once", async () => {
    const user = userEvent.setup();
    renderAppLayout(queryClient);
    await user.hover(screen.getByTestId("frame-menu-button"));
    expect(screen.getByTestId("app-nav")).toHaveAttribute("data-open");
    await user.click(screen.getByTestId("nav-runs"));
    const nav = screen.getByTestId("app-nav");
    expect(nav).not.toHaveAttribute("data-open");
    expect(nav).toHaveAttribute("data-instant");
  });

  it("narrow: the drawer holds the nav and the org, and a stored pin is ignored", async () => {
    const user = userEvent.setup();
    localStorage.setItem("nav-pinned", "true");
    mockUseMobileBreakpoint.mockReturnValue(true);
    renderAppLayout(queryClient);
    expect(screen.queryByTestId("app-nav")).not.toBeInTheDocument();
    expect(screen.queryByTestId("frame-menu-button")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("mobile-menu-button"));
    const navs = await screen.findAllByTestId("app-nav");
    expect(navs).toHaveLength(1);
    expect(navs[0]).toHaveAttribute("data-variant", "drawer");
    expect(document.querySelectorAll("#app-nav")).toHaveLength(1);
    expect(within(navs[0]).getByTestId("sidebar-active-org")).toBeInTheDocument();
    expect(localStorage.getItem("nav-pinned")).toBe("true");
  });

  it("narrow: the sheet keeps its inset even with a stored pin", () => {
    localStorage.setItem("nav-pinned", "true");
    mockUseMobileBreakpoint.mockReturnValue(true);
    renderAppLayout(queryClient);
    const main = screen.getByText("Runs Page").closest("main");
    expect(main).toHaveClass("mx-2");
    expect(document.querySelectorAll('[data-variant="rail"]')).toHaveLength(0);
  });

  it("subscribes to pending gates in both tiers", () => {
    renderAppLayout(queryClient);
    expect(mockPendingGatesSubscription).toHaveBeenCalled();
    mockPendingGatesSubscription.mockClear();
    mockUseMobileBreakpoint.mockReturnValue(true);
    renderAppLayout(queryClient);
    expect(mockPendingGatesSubscription).toHaveBeenCalled();
  });

  it("opens command palette on Ctrl+K and shows cached runs from PageResponse", async () => {
    const user = userEvent.setup();

    // Seed the cache with the exact key shape that useRuns produces:
    //   ["runs", status, name, pagination] → PageResponse<RunSummary>
    const runsPage: PageResponse<RunSummary> = {
      content: [
        {
          id: "abc-123-def",
          name: "My Cached Run",
          graphTemplateId: "tpl-1",
          templateName: "TestTemplate",
          status: "running",
          startedAt: null,
          completedAt: null,
          createdAt: "2025-01-01",
          autopilotId: null,
          storySpecVersion: null,
          softwareProject: null,
        },
      ],
      totalElements: 1,
      totalPages: 1,
      size: 20,
      number: 0,
      first: true,
      last: true,
      empty: false,
    };
    queryClient.setQueryData(["runs", undefined, undefined, undefined], runsPage);

    renderAppLayout(queryClient);

    // Open the command palette via Ctrl+K
    await user.keyboard("{Control>}k{/Control}");

    // The palette should be open
    await waitFor(() => {
      expect(screen.getByPlaceholderText("Type a command...")).toBeInTheDocument();
    });

    // The cached run should appear in the palette
    expect(screen.getByText("My Cached Run")).toBeInTheDocument();
    expect(screen.getByText("Recent Runs")).toBeInTheDocument();
  });

  it("does not show Recent Runs when cache is empty", async () => {
    const user = userEvent.setup();

    renderAppLayout(queryClient);

    await user.keyboard("{Control>}k{/Control}");

    await waitFor(() => {
      expect(screen.getByPlaceholderText("Type a command...")).toBeInTheDocument();
    });

    // No "Recent Runs" group should appear
    expect(screen.queryByText("Recent Runs")).not.toBeInTheDocument();
  });

  it("handles cached runs with filters (non-undefined status) in query key", async () => {
    const user = userEvent.setup();

    // Seed cache with a filtered query key
    const runsPage: PageResponse<RunSummary> = {
      content: [
        {
          id: "filtered-run-1",
          name: "Filtered Run",
          graphTemplateId: "tpl-1",
          templateName: "TestTemplate",
          status: "completed",
          startedAt: null,
          completedAt: null,
          createdAt: "2025-01-01",
          autopilotId: null,
          storySpecVersion: null,
          softwareProject: null,
        },
      ],
      totalElements: 1,
      totalPages: 1,
      size: 20,
      number: 0,
      first: true,
      last: true,
      empty: false,
    };
    queryClient.setQueryData(["runs", "completed", undefined, undefined], runsPage);

    renderAppLayout(queryClient);

    await user.keyboard("{Control>}k{/Control}");

    await waitFor(() => {
      expect(screen.getByPlaceholderText("Type a command...")).toBeInTheDocument();
    });

    // Should still find runs via prefix match even with non-default query key
    expect(screen.getByText("Filtered Run")).toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // Dynamic viewport height + full-bleed opt-in
  // -------------------------------------------------------------------------

  it("fills the column it is mounted in", () => {
    const { container } = renderAppLayout(queryClient);
    expect(container.firstElementChild).toHaveClass("h-full");
  });

  it("the page sits on the sheet, which scrolls and pads nothing", () => {
    renderAppLayout(queryClient);
    const main = screen.getByText("Runs Page").closest("main");
    expect(main).toHaveClass("overflow-auto", "bg-card", "rounded-xl", "shadow-sheet");
    expect(main?.className).not.toMatch(/\bp-4\b/);
  });

  it("stops scrolling when a page opts into full-bleed", () => {
    renderAppLayout(queryClient, <ToggleableFullBleedPage />);
    const main = screen.getByTestId("full-bleed-child").closest("main");
    expect(main).toHaveClass("overflow-hidden");
    expect(main).not.toHaveClass("overflow-auto");
  });

  it("a new page starts at the top of the sheet", async () => {
    const user = userEvent.setup();
    renderAppLayout(queryClient, <LinkingPage />);
    const main = screen.getByText("Open run").closest("main")!;
    main.scrollTop = 500;

    await user.click(screen.getByText("Open run"));

    expect(screen.getByText("Run Page")).toBeInTheDocument();
    expect(main.scrollTop).toBe(0);
  });

  it("a query-string change keeps the sheet's scroll", async () => {
    const user = userEvent.setup();
    renderAppLayout(queryClient, <LinkingPage />);
    const main = screen.getByText("Select node").closest("main")!;
    main.scrollTop = 500;

    await user.click(screen.getByText("Select node"));

    expect(screen.getByTestId("search")).toHaveTextContent("?node=n1");
    expect(main.scrollTop).toBe(500);
  });

  it("restores the scrolling main once the full-bleed page unmounts", async () => {
    const user = userEvent.setup();
    renderAppLayout(queryClient, <ToggleableFullBleedPage />);

    const main = screen.getByTestId("full-bleed-child").closest("main");
    expect(main).toHaveClass("overflow-hidden");

    await user.click(screen.getByText("Unmount"));

    expect(main).toHaveClass("overflow-auto");
  });
});
