import { Component, type ErrorInfo, type ReactNode } from "react";
import { isAuthEnabled, logout } from "@/lib/oidc";
import { Button } from "@/components/ui/button";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class OrgErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("OrgErrorBoundary caught error:", error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-screen flex-col items-center justify-center gap-4">
          <p className="text-destructive font-medium">Organization Error</p>
          <p className="text-muted-foreground text-sm">
            {this.state.error?.message ?? "An unexpected error occurred."}
          </p>
          <div className="flex gap-2">
            <Button
              onClick={() => {
                this.setState({ hasError: false, error: null });
                window.location.reload();
              }}
            >
              Retry
            </Button>
            {isAuthEnabled() && (
              <Button
                variant="outline"
                onClick={() => {
                  void logout();
                }}
              >
                Logout
              </Button>
            )}
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
