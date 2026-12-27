import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import TopBar, { type TopBarProps } from "@/components/layout/TopBar";

vi.mock("@/hooks/usePendingGates", () => ({
  usePendingGatesCount: vi.fn().mockReturnValue({ data: { count: 0 } }),
}));

vi.mock("@/lib/oidc", () => ({
  isAuthEnabled: vi.fn(() => false),
  login: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/components/AuthProvider", () => ({
  useAuth: vi.fn(),
}));

vi.mock("@/hooks/useKeyboardShortcuts", () => ({
  isMac: vi.fn(() => true),
}));

import { usePendingGatesCount } from "@/hooks/usePendingGates";
import { useAuth } from "@/components/AuthProvider";
import { isMac } from "@/hooks/useKeyboardShortcuts";

const mockCount = usePendingGatesCount as ReturnType<typeof vi.fn>;
const mockUseAuth = useAuth as ReturnType<typeof vi.fn>;
const mockIsMac = isMac as ReturnType<typeof vi.fn>;

const baseAuth = {
  authenticated: false,
  username: undefined,
  role: null,
  organizationSlug: undefined,
  memberships: [],
  logout: vi.fn(),
};

function makeProps(over: Partial<TopBarProps> = {}): TopBarProps {
  return {
    narrow: false,
    nav: {
      pinned: false,
      open: false,
      triggerOpensMenu: false,
      triggerRef: { current: null },
      triggerHandlers: {
        onPointerEnter: vi.fn(),
        onPointerLeave: vi.fn(),
        onPointerDown: vi.fn(),
        onClick: vi.fn(),
      },
    },
    drawerOpen: false,
    onToggleDrawer: vi.fn(),
    onOpenPalette: vi.fn(),
    onToggleFeed: vi.fn(),
    ...over,
  };
}

describe("TopBar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCount.mockReturnValue({ data: { count: 0 } });
    mockUseAuth.mockReturnValue(baseAuth);
    mockIsMac.mockReturnValue(true);
  });

  it("the wordmark sits beside the logo mark and is not a heading", () => {
    renderWithProviders(<TopBar {...makeProps()} />);

    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    const wordmark = screen.getByText("ChorusKube");
    expect(wordmark.parentElement?.querySelector('[data-testid="logo-mark"]')).not.toBeNull();
  });

  describe("the menu button", () => {
    it("wide: its click and pointerdown go to the trigger handlers, with aria-pressed following the pin", async () => {
      const user = userEvent.setup();
      const props = makeProps();
      const { rerender } = renderWithProviders(<TopBar {...props} />);

      const button = screen.getByTestId("frame-menu-button");
      expect(button).toBe(screen.getByRole("button", { name: "Pin navigation" }));
      expect(button).toHaveAttribute("aria-pressed", "false");
      expect(button).toHaveAttribute("aria-controls", "app-nav");
      await user.click(button);
      expect(props.nav.triggerHandlers.onPointerDown).toHaveBeenCalledTimes(1);
      expect(props.nav.triggerHandlers.onClick).toHaveBeenCalledTimes(1);

      rerender(<TopBar {...makeProps({ nav: { ...props.nav, pinned: true } })} />);
      expect(screen.getByTestId("frame-menu-button")).toHaveAttribute("aria-pressed", "true");
    });

    it("wide: pointer enter reaches the trigger handlers", async () => {
      const user = userEvent.setup();
      const props = makeProps();
      renderWithProviders(<TopBar {...props} />);

      await user.hover(screen.getByTestId("frame-menu-button"));
      expect(props.nav.triggerHandlers.onPointerEnter).toHaveBeenCalled();
    });

    it("narrow: opens the drawer", async () => {
      const user = userEvent.setup();
      const props = makeProps({ narrow: true, drawerOpen: true });
      renderWithProviders(<TopBar {...props} />);

      const button = screen.getByTestId("mobile-menu-button");
      expect(button).toBe(screen.getByRole("button", { name: "Open navigation menu" }));
      expect(button).toHaveAttribute("aria-expanded", "true");
      expect(screen.queryByTestId("frame-menu-button")).not.toBeInTheDocument();
      await user.click(button);
      expect(props.onToggleDrawer).toHaveBeenCalledTimes(1);
    });
  });

  it("the dot and the chip appear only while approvals wait", () => {
    const { unmount } = renderWithProviders(<TopBar {...makeProps()} />);
    expect(screen.queryByTestId("frame-menu-dot")).not.toBeInTheDocument();
    expect(screen.queryByTestId("approvals-chip")).not.toBeInTheDocument();
    unmount();

    mockCount.mockReturnValue({ data: { count: 3 } });
    renderWithProviders(<TopBar {...makeProps()} />);

    expect(screen.getByTestId("frame-menu-dot")).toHaveClass("absolute");
    const chip = screen.getByRole("link", { name: "3 awaiting approval" });
    expect(chip).toBe(screen.getByTestId("approvals-chip"));
    expect(chip).toHaveAttribute("href", "/approvals");
    expect(chip).toHaveClass("bg-tint-status-warning");
    // The chip sits in the right-anchored group, ahead of the bell, so its arrival moves nothing beside it.
    const bell = screen.getByRole("button", { name: "Activity feed" });
    expect(chip.parentElement).toBe(bell.parentElement);
    expect(chip.parentElement).toHaveClass("ml-auto");
    expect(chip.compareDocumentPosition(bell) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  describe("search", () => {
    it("opens the palette", async () => {
      const user = userEvent.setup();
      const props = makeProps();
      renderWithProviders(<TopBar {...props} />);

      const search = screen.getByTestId("frame-search");
      expect(search).toBe(screen.getByRole("button", { name: /Search or jump to…/ }));
      expect(search).toHaveAttribute("aria-keyshortcuts", "Meta+K");
      await user.click(search);
      expect(props.onOpenPalette).toHaveBeenCalledTimes(1);
    });

    it("the hint is the platform's chord", () => {
      const { unmount } = renderWithProviders(<TopBar {...makeProps()} />);
      expect(screen.getByTestId("frame-search")).toHaveTextContent("⌘K");
      unmount();

      mockIsMac.mockReturnValue(false);
      renderWithProviders(<TopBar {...makeProps()} />);
      expect(screen.getByTestId("frame-search")).toHaveTextContent("Ctrl K");
      expect(screen.getByTestId("frame-search")).toHaveAttribute("aria-keyshortcuts", "Control+K");
    });

    it("narrow: an icon button with the same name", async () => {
      const user = userEvent.setup();
      const props = makeProps({ narrow: true });
      renderWithProviders(<TopBar {...props} />);

      await user.click(screen.getByRole("button", { name: "Search or jump to…" }));
      expect(props.onOpenPalette).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("⌘K")).not.toBeInTheDocument();
    });
  });

  it("responsive classes keep a phone from scrolling sideways", () => {
    mockCount.mockReturnValue({ data: { count: 3 } });
    mockUseAuth.mockReturnValue({ ...baseAuth, organizationSlug: "acme-corp" });
    renderWithProviders(<TopBar {...makeProps()} />);

    expect(screen.getByText("ChorusKube")).toHaveClass("hidden", "sm:inline");
    expect(screen.getByText("3 awaiting approval")).toHaveClass("hidden", "lg:inline");
    expect(screen.getByTestId("frame-search")).toHaveClass("w-48", "lg:w-64");
    expect(screen.getByTestId("sidebar-active-org")).toBeInTheDocument();
  });

  it("narrow has no org pill (it moves into the drawer)", () => {
    mockUseAuth.mockReturnValue({ ...baseAuth, organizationSlug: "acme-corp" });

    const { unmount } = renderWithProviders(<TopBar {...makeProps()} />);
    expect(screen.getByTestId("sidebar-active-org")).toBeInTheDocument();
    unmount();

    renderWithProviders(<TopBar {...makeProps({ narrow: true })} />);
    expect(screen.queryByTestId("sidebar-active-org")).not.toBeInTheDocument();
  });

  it("the menu slot renders right after the menu button", () => {
    renderWithProviders(<TopBar {...makeProps({ menu: <nav data-testid="m" /> })} />);

    expect(screen.getByTestId("frame-menu-button").nextElementSibling).toBe(screen.getByTestId("m"));
  });

  it("OSS renders no account menu", () => {
    renderWithProviders(<TopBar {...makeProps()} />);

    expect(screen.queryByTestId("account-menu-trigger")).not.toBeInTheDocument();
  });

  it("an authenticated user gets the account menu in the right group, after the theme toggle", () => {
    mockUseAuth.mockReturnValue({ ...baseAuth, authenticated: true, username: "jdoe" });

    renderWithProviders(<TopBar {...makeProps()} />);

    const account = screen.getByTestId("account-menu-trigger");
    const theme = screen.getByRole("button", { name: "Toggle theme" });
    expect(account.parentElement).toHaveClass("ml-auto");
    expect(account.parentElement).toBe(theme.parentElement);
    expect(theme.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
