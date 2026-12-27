import { useMemo, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "react-router";
import { buildRouter } from "./router";
import { useExtensions } from "./ExtensionsContext";
import { ActivityFeedProvider } from "./hooks/useActivityFeed";
import { Toaster } from "./components/ui/toaster";
import { AuthProvider, useAuth } from "./components/AuthProvider";
import { OrgErrorBoundary } from "./components/OrgErrorBoundary";
import { retryTransientFailures } from "@/lib/queryRetry";
import { ImpersonationBannerSlot } from "@/lib/impersonation";
import InvitationAcceptPage from "./pages/InvitationAcceptPage";
import OnboardingWizard from "./pages/OnboardingWizard";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { refetchOnWindowFocus: false, retry: retryTransientFailures },
  },
});

function AuthenticatedApp() {
  const { onboardingCompleted } = useAuth();
  const { routes, authedProviders } = useExtensions();
  // Extensions are injected once at bootstrap, so `routes` is a stable reference and the
  // router is built once (recreating it would discard browser-history state).
  const router = useMemo(() => buildRouter(routes ?? []), [routes]);

  const authedProviderList = authedProviders ?? [];
  const content: ReactNode = (
    <ActivityFeedProvider>
      {/* The frame fills this column, not the viewport, or an injected banner overflows it. */}
      <div className="flex h-dvh flex-col">
        <ImpersonationBannerSlot />
        <div className="min-h-0 flex-1 overflow-y-auto">
          {!onboardingCompleted ? (
            <OnboardingWizard />
          ) : (
            <OrgErrorBoundary>
              <RouterProvider router={router} />
            </OrgErrorBoundary>
          )}
        </div>
      </div>
    </ActivityFeedProvider>
  );

  return (
    <>
      {authedProviderList.reduceRight<ReactNode>(
        (children, Provider) => <Provider>{children}</Provider>,
        content,
      )}
    </>
  );
}

export default function App() {
  // Invitation accept page lives outside AuthProvider — it manages its own
  // OIDC init (check-sso) and does not call /me on load.
  const isInvitationAcceptPath = window.location.pathname.match(
    /^\/invitations\/[^/]+$/,
  );

  return (
    <QueryClientProvider client={queryClient}>
      {isInvitationAcceptPath ? (
        <InvitationAcceptPage />
      ) : (
        <AuthProvider>
          <AuthenticatedApp />
        </AuthProvider>
      )}
      <Toaster />
    </QueryClientProvider>
  );
}
