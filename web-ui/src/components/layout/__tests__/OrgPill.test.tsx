import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import OrgPill from "@/components/layout/OrgPill";

vi.mock("@/lib/oidc", () => ({
  isAuthEnabled: vi.fn(() => false),
  login: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/components/AuthProvider", () => ({
  useAuth: vi.fn(),
}));

import { useAuth } from "@/components/AuthProvider";
import { login } from "@/lib/oidc";

const mockUseAuth = useAuth as ReturnType<typeof vi.fn>;
const mockLogin = vi.mocked(login);

const baseAuth = {
  authenticated: false,
  organizationId: undefined,
  organizationSlug: undefined,
  memberships: [],
};

const twoOrgs = {
  ...baseAuth,
  organizationId: "org-1",
  organizationSlug: "acme-corp",
  memberships: [
    { id: "org-1", slug: "acme-corp", displayName: "Acme Corp" },
    { id: "org-2", slug: "beta-co", displayName: "Beta Co" },
  ],
};

describe("OrgPill", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAuth.mockReturnValue(baseAuth);
  });

  it("renders nothing without an organizationSlug", () => {
    const { container } = renderWithProviders(<OrgPill />);

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId("sidebar-active-org")).not.toBeInTheDocument();
  });

  it("shows the active organization slug as a static pill with its title", () => {
    mockUseAuth.mockReturnValue({ ...baseAuth, organizationId: "org-1", organizationSlug: "acme-corp" });

    renderWithProviders(<OrgPill />);

    const pill = screen.getByTestId("sidebar-active-org");
    expect(pill).toHaveTextContent("acme-corp");
    expect(pill).toHaveAttribute("title", "Active organization: acme-corp");
  });

  it("renders a static slug (no dropdown trigger) when memberships has a single entry", () => {
    mockUseAuth.mockReturnValue({
      ...baseAuth,
      organizationId: "org-1",
      organizationSlug: "acme-corp",
      memberships: [{ id: "org-1", slug: "acme-corp", displayName: "Acme Corp" }],
    });

    renderWithProviders(<OrgPill />);

    expect(screen.getByTestId("sidebar-active-org")).toHaveTextContent("acme-corp");
    expect(screen.queryByTestId("sidebar-org-switcher-trigger")).not.toBeInTheDocument();
  });

  it("shrinks and truncates, so a crowded top bar does not overflow", () => {
    mockUseAuth.mockReturnValue(twoOrgs);

    renderWithProviders(<OrgPill />);

    // Button's base class is shrink-0; twMerge drops it only for a same-group `shrink`.
    const trigger = screen.getByTestId("sidebar-org-switcher-trigger");
    expect(trigger).toHaveClass("min-w-0", "shrink");
    expect(trigger).not.toHaveClass("shrink-0");
    expect(screen.getByTestId("sidebar-active-org")).toHaveClass("truncate");
  });

  it("renders the switcher trigger when memberships has more than one entry", () => {
    mockUseAuth.mockReturnValue(twoOrgs);

    renderWithProviders(<OrgPill />);

    const trigger = screen.getByTestId("sidebar-org-switcher-trigger");
    expect(trigger).toHaveAttribute("title", "Active organization: acme-corp — click to switch");
    expect(screen.getByTestId("sidebar-active-org")).toHaveTextContent("acme-corp");
  });

  it("opens a menu of radio items, the active one checked", async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue(twoOrgs);

    renderWithProviders(<OrgPill />);

    expect(screen.queryByTestId("sidebar-org-switcher-menu")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("sidebar-org-switcher-trigger"));

    expect(screen.getByTestId("sidebar-org-switcher-menu")).toBeInTheDocument();
    const active = screen.getByTestId("sidebar-org-switcher-item-acme-corp");
    const other = screen.getByTestId("sidebar-org-switcher-item-beta-co");
    expect(active).toHaveAttribute("role", "menuitemradio");
    expect(active).toHaveAttribute("aria-checked", "true");
    expect(other).toHaveAttribute("aria-checked", "false");
  });

  it("picking another membership triggers silent re-auth with the right scope", async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue(twoOrgs);

    renderWithProviders(<OrgPill />);

    await user.click(screen.getByTestId("sidebar-org-switcher-trigger"));
    await user.click(screen.getByTestId("sidebar-org-switcher-item-beta-co"));

    expect(mockLogin).toHaveBeenCalledTimes(1);
    expect(mockLogin).toHaveBeenCalledWith(
      expect.objectContaining({ scope: "openid organization:beta-co", silent: true }),
    );
  });

  it("closes the menu after a pick", async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue(twoOrgs);

    renderWithProviders(<OrgPill />);

    await user.click(screen.getByTestId("sidebar-org-switcher-trigger"));
    await user.click(screen.getByTestId("sidebar-org-switcher-item-beta-co"));

    expect(screen.queryByTestId("sidebar-org-switcher-menu")).not.toBeInTheDocument();
  });

  it("picking the active membership does NOT trigger re-auth", async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue(twoOrgs);

    renderWithProviders(<OrgPill />);

    await user.click(screen.getByTestId("sidebar-org-switcher-trigger"));
    await user.click(screen.getByTestId("sidebar-org-switcher-item-acme-corp"));

    expect(mockLogin).not.toHaveBeenCalled();
  });
});
