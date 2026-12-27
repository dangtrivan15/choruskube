import { describe, it, expect } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/__tests__/test-utils";
import PullRequestLinks from "../PullRequestLinks";
import type { RunPullRequestResponse } from "@/lib/types";

function makePr(overrides: Partial<RunPullRequestResponse> = {}): RunPullRequestResponse {
  return {
    id: crypto.randomUUID(),
    workflowRunId: "run-1",
    gitRepoId: "repo-1",
    nodeExecutionId: null,
    prUrl: "https://github.com/org/repo/pull/1",
    prNumber: 1,
    title: "feat: add login",
    repoName: "backend-api",
    repoUrl: "https://github.com/org/repo",
    createdAt: new Date().toISOString(),
    state: null,
    mergedAt: null,
    ...overrides,
  };
}

describe("PullRequestLinks", () => {
  it("renders nothing when pullRequests is empty", () => {
    const { container } = renderWithProviders(
      <PullRequestLinks pullRequests={[]} />
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders single PR with correct link and title", () => {
    const pr = makePr({
      prUrl: "https://github.com/org/backend/pull/42",
      title: "feat: add user auth",
      repoName: "backend",
    });

    renderWithProviders(<PullRequestLinks pullRequests={[pr]} />);

    expect(screen.getByText("Pull Requests")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: /add user auth/i });
    expect(link).toHaveAttribute("href", "https://github.com/org/backend/pull/42");
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByText("backend")).toBeInTheDocument();
  });

  it("renders two PRs with companion indicator", () => {
    const pr1 = makePr({ repoName: "backend-api", title: "feat: API" });
    const pr2 = makePr({ repoName: "frontend-app", title: "feat: UI" });

    renderWithProviders(
      <PullRequestLinks pullRequests={[pr1, pr2]} />
    );

    expect(screen.getByText("backend-api")).toBeInTheDocument();
    expect(screen.getByText("frontend-app")).toBeInTheDocument();
    expect(screen.getByText(/2 companion PRs/)).toBeInTheDocument();
  });

  it("displays 'repo' fallback when repoName is null", () => {
    const pr = makePr({ repoName: null });

    renderWithProviders(<PullRequestLinks pullRequests={[pr]} />);

    expect(screen.getByText("repo")).toBeInTheDocument();
  });

  it("displays PR number fallback when title is null", () => {
    const pr = makePr({ title: null, prNumber: 99 });

    renderWithProviders(<PullRequestLinks pullRequests={[pr]} />);

    expect(screen.getByText("PR #99")).toBeInTheDocument();
  });

  it("renders N PRs correctly", () => {
    const prs = [
      makePr({ repoName: "svc-a", title: "PR A" }),
      makePr({ repoName: "svc-b", title: "PR B" }),
      makePr({ repoName: "svc-c", title: "PR C" }),
    ];

    renderWithProviders(<PullRequestLinks pullRequests={prs} />);

    expect(screen.getByText("svc-a")).toBeInTheDocument();
    expect(screen.getByText("svc-b")).toBeInTheDocument();
    expect(screen.getByText("svc-c")).toBeInTheDocument();
    expect(screen.getByText(/3 companion PRs/)).toBeInTheDocument();
  });

  it("applies mobile-stack + desktop-inline classes on the link", () => {
    const pr = makePr({ title: "feat: add user auth" });

    renderWithProviders(<PullRequestLinks pullRequests={[pr]} />);

    const link = screen.getByRole("link", { name: /add user auth/i });
    expect(link).toHaveClass("w-full");
    expect(link).toHaveClass("min-w-0");
    expect(link).toHaveClass("max-w-full");
    expect(link).toHaveClass("sm:w-auto");
    expect(link).toHaveClass("sm:max-w-md");
  });

  it.each(["list", "inline"] as const)("%s: chips draw no border and their hover tint does not animate", (variant) => {
    renderWithProviders(<PullRequestLinks pullRequests={[makePr()]} variant={variant} />);

    const link = screen.getByTestId("pull-request-link");
    expect(link.className).not.toMatch(/\bborder\b/);
    expect(link).toHaveClass("bg-wash", "hover:bg-wash-strong");
    expect(link.className).not.toMatch(/\btransition-/);
  });

  it("the repo name is muted mono text, not a badge", () => {
    renderWithProviders(<PullRequestLinks pullRequests={[makePr({ repoName: "backend" })]} />);

    const repo = screen.getByText("backend");
    expect(repo).toHaveClass("font-mono", "text-muted-foreground");
    expect(repo).not.toHaveAttribute("data-slot", "badge");
  });

  it("applies title and aria-label with PR title", () => {
    const pr = makePr({ title: "feat: add user auth" });

    renderWithProviders(<PullRequestLinks pullRequests={[pr]} />);

    const link = screen.getByRole("link", { name: /add user auth/i });
    expect(link).toHaveAttribute("title", "feat: add user auth");
    expect(link).toHaveAttribute(
      "aria-label",
      "backend-api: Open feat: add user auth on GitHub"
    );
  });

  it("falls back to PR # in title and aria-label when title is null", () => {
    const pr = makePr({ title: null, prNumber: 99 });

    renderWithProviders(<PullRequestLinks pullRequests={[pr]} />);

    const link = screen.getByRole("link", { name: /Open PR #99 on GitHub/i });
    expect(link).toHaveAttribute("title", "PR #99");
    expect(link).toHaveAttribute("aria-label", "backend-api: Open PR #99 on GitHub");
  });

  it("marks decorative icons as aria-hidden", () => {
    const pr = makePr({ title: "feat: add login" });

    const { container } = renderWithProviders(
      <PullRequestLinks pullRequests={[pr]} />
    );

    // Header GitPullRequest icon + per-PR ExternalLink icon should both
    // be marked aria-hidden so screen readers don't read them out.
    const hidden = container.querySelectorAll('[aria-hidden="true"]');
    // 1 header icon + 1 ExternalLink icon for the single PR = 2.
    expect(hidden.length).toBeGreaterThanOrEqual(2);
  });

  it("shows a Merged badge when mergedAt is set", () => {
    const pr = makePr({ mergedAt: "2026-01-01T00:00:00Z", state: "closed" });
    renderWithProviders(<PullRequestLinks pullRequests={[pr]} />);

    expect(screen.getByTestId("pull-request-state")).toHaveTextContent("Merged");
  });

  it("shows an Open badge when state is open and not merged", () => {
    const pr = makePr({ state: "open", mergedAt: null });
    renderWithProviders(<PullRequestLinks pullRequests={[pr]} />);

    expect(screen.getByTestId("pull-request-state")).toHaveTextContent("Open");
  });

  it("shows a Closed badge when state is closed and not merged", () => {
    const pr = makePr({ state: "closed", mergedAt: null });
    renderWithProviders(<PullRequestLinks pullRequests={[pr]} />);

    expect(screen.getByTestId("pull-request-state")).toHaveTextContent("Closed");
  });

  it("renders no state badge when state and mergedAt are both null", () => {
    const pr = makePr({ state: null, mergedAt: null });
    renderWithProviders(<PullRequestLinks pullRequests={[pr]} />);

    expect(screen.queryByTestId("pull-request-state")).not.toBeInTheDocument();
  });

  it("includes the status in the link's aria-label when known", () => {
    const pr = makePr({ title: "feat: add user auth", state: "open", mergedAt: null });
    renderWithProviders(<PullRequestLinks pullRequests={[pr]} />);

    const link = screen.getByRole("link", { name: /add user auth/i });
    expect(link).toHaveAttribute("aria-label", "backend-api: Open feat: add user auth on GitHub (open)");
  });

  describe("inline variant", () => {
    it("has no heading or companion-count footer", () => {
      const prs = [makePr({ title: "feat: A" }), makePr({ title: "feat: B" })];
      renderWithProviders(<PullRequestLinks pullRequests={prs} variant="inline" />);

      expect(screen.queryByText("Pull Requests")).not.toBeInTheDocument();
      expect(screen.queryByText(/companion PRs/)).not.toBeInTheDocument();
    });

    it("keeps every link's test id, href and rel", () => {
      const pr = makePr({
        title: "feat: add user auth",
        prUrl: "https://github.com/org/backend/pull/42",
      });
      renderWithProviders(<PullRequestLinks pullRequests={[pr]} variant="inline" />);

      const link = screen.getByTestId("pull-request-link");
      expect(link).toHaveAttribute("href", "https://github.com/org/backend/pull/42");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
      expect(link).toHaveClass("max-w-xs");
    });

    it("shows the repo and an arrow, and is named by the full title and state", () => {
      const pr = makePr({ title: "feat: add user auth", repoName: "backend", state: "open" });
      renderWithProviders(<PullRequestLinks pullRequests={[pr]} variant="inline" />);

      const link = screen.getByTestId("pull-request-link");
      expect(link).toHaveTextContent(/^backend$/);
      expect(link).toHaveAttribute("aria-label", "backend: Open feat: add user auth on GitHub (open)");
      expect(screen.queryByTestId("pull-request-state")).not.toBeInTheDocument();
    });
  });

  it("an inline chip's accessible name starts with its visible repo name", () => {
    renderWithProviders(
      <PullRequestLinks pullRequests={[makePr({ repoName: "backend-api", title: "feat: API", state: "open" })]} variant="inline" />,
    );
    expect(screen.getByTestId("pull-request-link")).toHaveAccessibleName(/^backend-api: Open feat: API on GitHub/);
  });
});
