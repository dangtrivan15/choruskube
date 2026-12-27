import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { Building2 } from "lucide-react";
import { renderWithProviders } from "@/__tests__/test-utils";
import NavMenu from "@/components/layout/NavMenu";
import { ExtensionsProvider } from "@/ExtensionsContext";
import type { NavItem } from "@/extensions";

const cloudNavItems: NavItem[] = [
  { to: "/admin/organizations", label: "Organizations", icon: Building2, platformAdminOnly: true, shortcutHint: "g O" },
  {
    to: (ctx) => (ctx.organizationId ? `/organizations/${ctx.organizationId}` : undefined),
    label: "My Organization",
    icon: Building2,
    shortcutHint: "g o",
    testId: "nav-my-organization",
  },
];

function withNav(children: ReactNode) {
  return <ExtensionsProvider value={{ navItems: cloudNavItems }}>{children}</ExtensionsProvider>;
}

vi.mock("@/hooks/usePendingGates", () => ({
  usePendingGatesCount: vi.fn().mockReturnValue({ data: { count: 0 } }),
}));

vi.mock("@/components/AuthProvider", () => ({
  useAuth: vi.fn(() => ({
    authenticated: false,
    token: undefined,
    username: undefined,
    roles: [],
    activeOrg: null,
    memberships: [],
    organizationId: undefined,
    organizationSlug: undefined,
    role: null,
    platformAdmin: false,
    actingAsPlatformAdmin: false,
    logout: vi.fn(),
  })),
}));

import { usePendingGatesCount } from "@/hooks/usePendingGates";
import { useAuth } from "@/components/AuthProvider";

const mockUsePendingGatesCount = usePendingGatesCount as ReturnType<typeof vi.fn>;
const mockUseAuth = useAuth as ReturnType<typeof vi.fn>;

const baseAuth = {
  authenticated: false,
  token: undefined,
  username: undefined,
  roles: [],
  activeOrg: null,
  memberships: [],
  organizationId: undefined,
  organizationSlug: undefined,
  role: null,
  platformAdmin: false,
  actingAsPlatformAdmin: false,
  logout: vi.fn(),
};

describe("NavMenu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUsePendingGatesCount.mockReturnValue({ data: { count: 0 } });
    mockUseAuth.mockReturnValue(baseAuth);
  });

  it("renders navigation items", () => {
    renderWithProviders(<NavMenu variant="rail" />);

    expect(screen.getByText("Runs")).toBeInTheDocument();
    expect(screen.getByText("Approvals")).toBeInTheDocument();
    expect(screen.getByText("Software Projects")).toBeInTheDocument();
  });

  it("core items render in order with their ids and hrefs", () => {
    renderWithProviders(<NavMenu variant="rail" />);

    const links = within(screen.getByTestId("app-nav")).getAllByRole("link");
    const core = [
      ["nav-analytics", "/analytics"],
      ["nav-roadmap", "/roadmap"],
      ["nav-approvals", "/approvals"],
      ["nav-runs", "/runs"],
      ["nav-software projects", "/git-repos"],
      ["nav-documentation", "/docs"],
      ["nav-autopilot", "/autopilot"],
    ];
    expect(links.slice(0, core.length).map((l) => [l.getAttribute("data-testid"), l.getAttribute("href")])).toEqual(core);
  });

  it("a link's name is its label, and its hint is aria-hidden text", () => {
    renderWithProviders(<NavMenu variant="rail" />);

    const runs = screen.getByRole("link", { name: "Runs" });
    const hint = within(runs).getByText("g r");
    expect(hint).toHaveAttribute("aria-hidden", "true");
    expect(runs.querySelector("kbd")).toBeNull();
  });

  it("the active item is marked by aria-current and the iris tint", () => {
    renderWithProviders(<NavMenu variant="rail" />, { initialEntries: ["/runs"] });

    const runs = screen.getByTestId("nav-runs");
    expect(runs).toHaveAttribute("aria-current", "page");
    expect(runs).toHaveClass("bg-ring/12", "shadow-[inset_2px_0_0_var(--ring)]", "text-foreground");
    // The active hint reads at foreground ink: muted misses 4.5:1 on the selected tint in dark.
    expect(within(runs).getByText("g r")).toHaveClass("text-foreground");
    expect(screen.getByTestId("nav-approvals")).toHaveClass("text-muted-foreground");
  });

  it("items carry no transition class, so a state change is instant", () => {
    renderWithProviders(<NavMenu variant="rail" />, { initialEntries: ["/runs"] });

    for (const link of within(screen.getByTestId("app-nav")).getAllByRole("link")) {
      expect(link.className).not.toMatch(/transition/);
    }
  });

  it("items carry the stagger index", () => {
    renderWithProviders(<NavMenu variant="rail" />);

    const links = within(screen.getByTestId("app-nav")).getAllByRole("link");
    expect(links[2].style.getPropertyValue("--nav-i")).toBe("2");
    for (const link of links.slice(0, 7)) expect(link).toHaveAttribute("data-slot", "nav-item");
  });

  it("shows badge when there are pending gates, replacing the hint, with no border", () => {
    mockUsePendingGatesCount.mockReturnValue({ data: { count: 3 } });

    renderWithProviders(<NavMenu variant="rail" />);

    const badge = screen.getByTestId("nav-approvals-badge");
    expect(badge).toHaveTextContent("3");
    expect(badge.className).not.toMatch(/\bborder/);
    expect(within(screen.getByTestId("nav-approvals")).queryByText("g a")).not.toBeInTheDocument();
  });

  it("does not show badge when pending count is zero", () => {
    renderWithProviders(<NavMenu variant="rail" />);

    expect(screen.queryByTestId("nav-approvals-badge")).not.toBeInTheDocument();
    expect(screen.queryByText("0")).not.toBeInTheDocument();
  });

  it("calls onNavigate when a nav link is clicked", async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();

    renderWithProviders(<NavMenu variant="rail" onNavigate={onNavigate} />);

    await user.click(screen.getByText("Runs"));
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it("does not error when onNavigate is undefined", async () => {
    const user = userEvent.setup();

    renderWithProviders(<NavMenu variant="rail" />);

    await user.click(screen.getByText("Runs"));
    expect(screen.getByText("Runs")).toBeInTheDocument();
  });

  it("is the Main navigation landmark", () => {
    renderWithProviders(<NavMenu variant="rail" />);

    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(nav).toHaveAttribute("id", "app-nav");
    expect(nav).toHaveAttribute("data-testid", "app-nav");
  });

  describe("variants", () => {
    it("the overlay is inert and unmarked while closed", () => {
      renderWithProviders(<NavMenu variant="overlay" />);

      const nav = screen.getByTestId("app-nav");
      expect(nav).toHaveAttribute("inert");
      expect(nav).not.toHaveAttribute("data-open");
      expect(nav).toHaveClass("motion-nav", "bg-popover", "shadow-overlay", "rounded-xl");
    });

    it("open and instant pass through to the overlay", () => {
      renderWithProviders(<NavMenu variant="overlay" open instant />);

      const nav = screen.getByTestId("app-nav");
      expect(nav).toHaveAttribute("data-open");
      expect(nav).toHaveAttribute("data-instant");
      expect(nav).not.toHaveAttribute("inert");
    });

    it("the rail slides on motion-rail and has no fill; pinned it is the live landmark", () => {
      renderWithProviders(<NavMenu variant="rail" pinned />);

      const nav = screen.getByTestId("app-nav");
      expect(nav).toHaveClass("motion-rail", "overflow-hidden");
      expect(nav).not.toHaveClass("motion-nav");
      expect(nav).not.toHaveClass("bg-popover");
      expect(nav).toHaveAttribute("data-pinned");
      expect(nav).toHaveAttribute("id", "app-nav");
      expect(nav).not.toHaveAttribute("inert");
      expect(nav).not.toHaveAttribute("aria-hidden");
    });

    it("unpinned, the rail stays mounted but is inert, aria-hidden and without the landmark's id and test id", () => {
      renderWithProviders(<NavMenu variant="rail" pinned={false} />);

      const nav = screen.getByTestId("app-nav-rail");
      expect(nav).toHaveAttribute("data-variant", "rail");
      expect(nav).toHaveClass("motion-rail");
      expect(nav).toHaveAttribute("inert");
      expect(nav).toHaveAttribute("aria-hidden", "true");
      expect(nav).not.toHaveAttribute("data-pinned");
      expect(nav).not.toHaveAttribute("id");
      expect(screen.queryByTestId("app-nav")).not.toBeInTheDocument();
      expect(screen.queryByTestId("nav-runs")).not.toBeInTheDocument();
      expect(screen.queryByTestId("sidebar-saas-nudge")).not.toBeInTheDocument();
    });

    it("the rail keeps its list at 210px inside, so narrowing does not reflow it", () => {
      renderWithProviders(<NavMenu variant="rail" pinned />);

      const list = screen.getByRole("list");
      expect(list.parentElement).toHaveClass("w-[210px]");
      expect(list.parentElement?.parentElement).toBe(screen.getByTestId("app-nav"));
    });

    it("the Pin menu button shows only while openedByTap, and pins", async () => {
      const user = userEvent.setup();
      const onPin = vi.fn();
      const { rerender } = renderWithProviders(<NavMenu variant="overlay" open onPin={onPin} />);
      expect(screen.queryByRole("button", { name: "Pin menu" })).not.toBeInTheDocument();

      rerender(<NavMenu variant="overlay" open openedByTap onPin={onPin} />);
      await user.click(screen.getByRole("button", { name: "Pin menu" }));
      expect(onPin).toHaveBeenCalledTimes(1);

      rerender(<NavMenu variant="rail" pinned openedByTap onPin={onPin} />);
      expect(screen.queryByRole("button", { name: "Pin menu" })).not.toBeInTheDocument();
    });

    it("the Pin menu button stays rendered while the overlay closes", () => {
      renderWithProviders(<NavMenu variant="overlay" open={false} openedByTap onPin={vi.fn()} />);

      expect(screen.getByRole("button", { name: "Pin menu", hidden: true })).toBeInTheDocument();
      expect(screen.getByTestId("app-nav")).toHaveAttribute("inert");
    });

    it("the drawer has no fill of its own and renders its header", () => {
      renderWithProviders(<NavMenu variant="drawer" header={<div>drawer header</div>} />);

      const nav = screen.getByTestId("app-nav");
      expect(nav.className).not.toMatch(/bg-sidebar|bg-popover/);
      expect(screen.getByText("drawer header")).toBeInTheDocument();
    });

    it("the drawer renders no shortcut hints, the rail does", () => {
      const { unmount } = renderWithProviders(<NavMenu variant="drawer" />);
      expect(screen.queryByText("g r")).not.toBeInTheDocument();
      unmount();
      renderWithProviders(<NavMenu variant="rail" />);
      expect(screen.getByText("g r")).toBeInTheDocument();
    });

    it("the drawer wraps its header so it keeps its own width", () => {
      renderWithProviders(<NavMenu variant="drawer" header={<div>drawer header</div>} />);
      expect(screen.getByText("drawer header").parentElement).toHaveClass("mb-3", "flex");
    });

    it("the overlay scrolls within the viewport", () => {
      renderWithProviders(<NavMenu variant="overlay" />);
      expect(screen.getByTestId("app-nav")).toHaveClass("max-h-[calc(100dvh-3.5rem)]", "overflow-y-auto");
    });

    it("the overlay's handlers reach the nav", async () => {
      const onPointerEnter = vi.fn();
      renderWithProviders(
        <NavMenu
          variant="overlay"
          open
          handlers={{ onPointerEnter, onPointerLeave: vi.fn(), onFocus: vi.fn(), onBlur: vi.fn() }}
        />,
      );

      await userEvent.setup().hover(screen.getByTestId("app-nav"));
      expect(onPointerEnter).toHaveBeenCalled();
    });
  });

  // --- extension seam: injected items render in every variant ---

  describe.each(["overlay", "rail", "drawer"] as const)("injected items in the %s", (variant) => {
    it("shows an injected item next to the core ones", () => {
      mockUseAuth.mockReturnValue({ ...baseAuth, organizationId: "org-1" });

      renderWithProviders(withNav(<NavMenu variant={variant} open />));

      expect(screen.getByTestId("nav-my-organization")).toHaveAttribute("href", "/organizations/org-1");
      expect(screen.getByTestId("nav-runs")).toBeInTheDocument();
    });
  });

  it("hides injected platformAdminOnly nav item when not platform admin", () => {
    mockUseAuth.mockReturnValue({
      ...baseAuth,
      platformAdmin: false,
      actingAsPlatformAdmin: false,
      organizationId: "test-org-id-123",
    });

    renderWithProviders(withNav(<NavMenu variant="rail" />));

    expect(screen.queryByText("Organizations")).not.toBeInTheDocument();
  });

  it("shows injected Organizations item when acting as platform admin", () => {
    mockUseAuth.mockReturnValue({
      ...baseAuth,
      platformAdmin: true,
      actingAsPlatformAdmin: true,
      organizationSlug: "system",
    });

    renderWithProviders(withNav(<NavMenu variant="rail" />));

    expect(screen.getByText("Organizations")).toBeInTheDocument();
  });

  it("hides Organizations when platform admin has switched working org away from system", () => {
    mockUseAuth.mockReturnValue({
      ...baseAuth,
      platformAdmin: true,
      actingAsPlatformAdmin: false,
      organizationId: "new-org-id",
      organizationSlug: "acme-corp",
    });

    renderWithProviders(withNav(<NavMenu variant="rail" />));

    expect(screen.queryByText("Organizations")).not.toBeInTheDocument();
    expect(screen.getByText("My Organization")).toBeInTheDocument();
  });

  it("does not render an ADMIN section header", () => {
    mockUseAuth.mockReturnValue({ ...baseAuth, platformAdmin: true, actingAsPlatformAdmin: true });

    renderWithProviders(withNav(<NavMenu variant="rail" />));

    expect(screen.queryByText("Admin")).not.toBeInTheDocument();
    expect(screen.queryByText("ADMIN")).not.toBeInTheDocument();
  });

  it("resolves the injected My Organization link to the per-org path", () => {
    mockUseAuth.mockReturnValue({ ...baseAuth, organizationId: "test-org-id-123" });

    renderWithProviders(withNav(<NavMenu variant="rail" />));

    const link = screen.getByTestId("nav-my-organization");
    expect(link).toHaveAttribute("href", "/organizations/test-org-id-123");
  });

  it("drops the injected My Organization link when its `to` resolves to undefined (no org)", () => {
    mockUseAuth.mockReturnValue({ ...baseAuth, organizationId: undefined });

    renderWithProviders(withNav(<NavMenu variant="rail" />));

    expect(screen.queryByText("My Organization")).not.toBeInTheDocument();
  });

  it("renders no org nav items in OSS (nothing injected)", () => {
    mockUseAuth.mockReturnValue({
      ...baseAuth,
      platformAdmin: true,
      actingAsPlatformAdmin: true,
      organizationId: "test-org-id-123",
    });

    renderWithProviders(<NavMenu variant="rail" />);

    expect(screen.queryByText("Organizations")).not.toBeInTheDocument();
    expect(screen.queryByText("My Organization")).not.toBeInTheDocument();
  });

  // --- SaaS nudge footer ---

  it("renders the SaaS nudge link to ChorusKube Cloud opening in a new tab", () => {
    renderWithProviders(<NavMenu variant="rail" />);

    const nudge = screen.getByTestId("sidebar-saas-nudge");
    expect(nudge).toHaveAttribute(
      "href",
      "https://choruskube.com/?utm_source=oss&utm_medium=webui&utm_campaign=sidebar-nudge",
    );
    expect(nudge).toHaveAttribute("target", "_blank");
    expect(nudge).toHaveAttribute("rel", expect.stringContaining("noopener"));
    expect(nudge).toHaveTextContent("Try ChorusKube Cloud");
  });

  it("calls onNavigate when the SaaS nudge is clicked", async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    renderWithProviders(<NavMenu variant="overlay" open onNavigate={onNavigate} />);

    const nudge = screen.getByTestId("sidebar-saas-nudge");
    nudge.addEventListener("click", (e) => e.preventDefault());
    await user.click(nudge);

    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it("hides the SaaS nudge when an extension sets showSaaSNudge=false", () => {
    renderWithProviders(
      <ExtensionsProvider value={{ showSaaSNudge: false }}>
        <NavMenu variant="rail" />
      </ExtensionsProvider>,
    );

    expect(screen.queryByTestId("sidebar-saas-nudge")).not.toBeInTheDocument();
  });
});
