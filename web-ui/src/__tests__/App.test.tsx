import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import App from "@/App";
import AppLayout from "@/components/layout/AppLayout";
import { setImpersonation } from "@/lib/impersonation";

vi.mock("@/hooks/usePendingGates", () => ({
  usePendingGatesCount: vi.fn().mockReturnValue({ data: { count: 0 } }),
}));
vi.mock("@/hooks/usePendingGatesSubscription", () => ({
  usePendingGatesSubscription: vi.fn(),
}));
vi.mock("@/hooks/useMobileBreakpoint", () => ({
  useMobileBreakpoint: () => false,
}));

vi.mock("@/components/AuthProvider", () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({
    authenticated: true,
    onboardingCompleted: true,
    organizationId: "org-1",
    organizationSlug: "acme-corp",
    memberships: [{ id: "org-1", slug: "acme-corp", displayName: "Acme Corp" }],
    actingAsPlatformAdmin: false,
  }),
}));

vi.mock("@/router", () => ({
  buildRouter: () =>
    createMemoryRouter(
      [{ element: <AppLayout />, children: [{ path: "/", element: <div>Routed Page</div> }] }],
      { initialEntries: ["/"] },
    ),
}));

describe("App", () => {
  beforeEach(() => {
    localStorage.setItem("nav-pinned", "false");
    setImpersonation({
      store: {
        getSnapshot: () => ({ orgId: "o", orgSlug: "acme" }),
        getImpersonation: () => ({ orgId: "o", orgSlug: "acme" }),
        subscribe: () => () => {},
      },
      Banner: () => <div data-testid="injected-banner" />,
    });
  });

  afterEach(() => {
    setImpersonation(undefined);
    localStorage.clear();
  });

  // A frame sized to the viewport beside the banner would overflow the screen by the banner's height.
  it("an injected banner and the routed page share one full-height column", () => {
    render(<App />);
    const banner = screen.getByTestId("injected-banner");
    const column = banner.parentElement as HTMLElement;
    expect(column).toHaveClass("h-dvh", "flex", "flex-col");
    expect(column.firstElementChild).toBe(banner);
    const region = column.children[1] as HTMLElement;
    expect(region).toHaveClass("min-h-0", "flex-1");
    const frame = region.firstElementChild as HTMLElement;
    expect(frame).toContainElement(screen.getByText("Routed Page"));
    expect(frame).toHaveClass("h-full");
    expect(frame).not.toHaveClass("h-dvh");
  });
});
