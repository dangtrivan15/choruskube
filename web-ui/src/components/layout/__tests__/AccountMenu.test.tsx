import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import AccountMenu from "@/components/layout/AccountMenu";

vi.mock("@/lib/oidc", () => ({
  isAuthEnabled: vi.fn(() => false),
  login: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/components/AuthProvider", () => ({
  useAuth: vi.fn(),
}));

import { useAuth } from "@/components/AuthProvider";
import { isAuthEnabled } from "@/lib/oidc";

const mockUseAuth = useAuth as ReturnType<typeof vi.fn>;
const mockIsAuthEnabled = isAuthEnabled as ReturnType<typeof vi.fn>;

const baseAuth = {
  authenticated: false,
  username: undefined,
  role: null,
  logout: vi.fn(),
};

describe("AccountMenu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsAuthEnabled.mockReturnValue(false);
    mockUseAuth.mockReturnValue(baseAuth);
  });

  it("renders nothing unauthenticated", () => {
    const { container } = renderWithProviders(<AccountMenu />);

    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when authenticated without a username", () => {
    mockUseAuth.mockReturnValue({ ...baseAuth, authenticated: true });

    renderWithProviders(<AccountMenu />);

    expect(screen.queryByTestId("account-menu-trigger")).not.toBeInTheDocument();
  });

  it("the trigger is named for the account", () => {
    mockUseAuth.mockReturnValue({ ...baseAuth, authenticated: true, username: "jdoe" });

    renderWithProviders(<AccountMenu />);

    expect(screen.getByRole("button", { name: "Account: jdoe" })).toBe(screen.getByTestId("account-menu-trigger"));
  });

  it("the name includes the visible role badge, so a label matches what shows", () => {
    mockIsAuthEnabled.mockReturnValue(true);
    mockUseAuth.mockReturnValue({ ...baseAuth, authenticated: true, username: "jdoe", role: "org-admin" });

    renderWithProviders(<AccountMenu />);

    expect(screen.getByRole("button", { name: "Account: jdoe, Admin" })).toBe(
      screen.getByTestId("account-menu-trigger"),
    );
  });

  it("the trigger and its badge can shrink, with the badge text truncating", () => {
    mockIsAuthEnabled.mockReturnValue(true);
    mockUseAuth.mockReturnValue({ ...baseAuth, authenticated: true, username: "jdoe", role: "operator" });

    renderWithProviders(<AccountMenu />);

    const trigger = screen.getByTestId("account-menu-trigger");
    expect(trigger).toHaveClass("min-w-0", "shrink");
    expect(trigger).not.toHaveClass("shrink-0");
    const badge = screen.getByTestId("sidebar-role-badge");
    expect(badge).toHaveClass("min-w-0", "shrink", "max-w-24");
    expect(badge).not.toHaveClass("shrink-0");
    expect(within(badge).getByText("Operator")).toHaveClass("truncate");
  });

  it("shows role badge with correct text when auth is enabled, on the closed trigger", () => {
    mockIsAuthEnabled.mockReturnValue(true);
    mockUseAuth.mockReturnValue({ ...baseAuth, authenticated: true, username: "jdoe", role: "operator" });

    renderWithProviders(<AccountMenu />);

    const badge = screen.getByTestId("sidebar-role-badge");
    expect(badge).toHaveTextContent("Operator");
    expect(screen.getByTestId("account-menu-trigger")).toContainElement(badge);
  });

  it("does not show role badge when auth is disabled", () => {
    mockUseAuth.mockReturnValue({ ...baseAuth, authenticated: true, username: "jdoe", role: "org-admin" });

    renderWithProviders(<AccountMenu />);

    expect(screen.queryByTestId("sidebar-role-badge")).not.toBeInTheDocument();
  });

  it("shows admin badge for org-admin", () => {
    mockIsAuthEnabled.mockReturnValue(true);
    mockUseAuth.mockReturnValue({ ...baseAuth, authenticated: true, username: "admin-user", role: "org-admin" });

    renderWithProviders(<AccountMenu />);

    expect(screen.getByTestId("sidebar-role-badge")).toHaveTextContent("Admin");
  });

  it("shows viewer badge", () => {
    mockIsAuthEnabled.mockReturnValue(true);
    mockUseAuth.mockReturnValue({ ...baseAuth, authenticated: true, username: "viewer-user", role: "viewer" });

    renderWithProviders(<AccountMenu />);

    expect(screen.getByTestId("sidebar-role-badge")).toHaveTextContent("Viewer");
  });

  it("Logout, named and titled Logout, calls logout", async () => {
    const user = userEvent.setup();
    const logout = vi.fn();
    mockUseAuth.mockReturnValue({ ...baseAuth, authenticated: true, username: "jdoe", logout });

    renderWithProviders(<AccountMenu />);

    await user.click(screen.getByTestId("account-menu-trigger"));
    const item = screen.getByRole("menuitem", { name: "Logout" });
    expect(item).toHaveAttribute("title", "Logout");
    await user.click(item);

    expect(logout).toHaveBeenCalledTimes(1);
  });

  it("the open menu leads with the username as a non-interactive row", async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({ ...baseAuth, authenticated: true, username: "jdoe" });

    renderWithProviders(<AccountMenu />);

    await user.click(screen.getByTestId("account-menu-trigger"));

    const menu = screen.getByRole("menu");
    const name = within(menu).getByText("jdoe");
    expect(within(menu).queryByRole("menuitem", { name: "jdoe" })).not.toBeInTheDocument();
    const logout = within(menu).getByRole("menuitem", { name: "Logout" });
    expect(name.compareDocumentPosition(logout) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("on a phone the role sits in the account menu, not on the trigger", async () => {
    const user = userEvent.setup();
    mockIsAuthEnabled.mockReturnValue(true);
    mockUseAuth.mockReturnValue({ ...baseAuth, authenticated: true, username: "jdoe", role: "org-admin" });

    renderWithProviders(<AccountMenu />);

    const onTrigger = screen.getByTestId("sidebar-role-badge");
    expect(onTrigger).toHaveClass("hidden", "md:inline-flex");
    expect(screen.queryByTestId("account-menu-role")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("account-menu-trigger"));

    const menu = screen.getByRole("menu");
    const inMenu = within(menu).getByTestId("account-menu-role");
    expect(inMenu).toHaveTextContent("Admin");
    expect(inMenu).toHaveClass("md:hidden");
    expect(inMenu.className).toContain("bg-tint-primary");
    expect(onTrigger.className).toContain("bg-tint-primary");
    const name = within(menu).getByText("jdoe");
    expect(name.compareDocumentPosition(inMenu) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("the menu shows no role when auth is off", async () => {
    const user = userEvent.setup();
    mockUseAuth.mockReturnValue({ ...baseAuth, authenticated: true, username: "jdoe", role: "org-admin" });

    renderWithProviders(<AccountMenu />);
    await user.click(screen.getByTestId("account-menu-trigger"));

    expect(screen.queryByTestId("account-menu-role")).not.toBeInTheDocument();
  });
});
