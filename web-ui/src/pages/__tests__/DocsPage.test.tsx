import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import { renderWithProviders } from "@/__tests__/test-utils";
import DocsPage from "@/pages/DocsPage";
import { ApiError } from "@/lib/api";

vi.mock("@/hooks/useDocs", () => ({
  useDocsList: vi.fn(),
  useDocsPage: vi.fn(),
}));

// Spy on MarkdownViewer to assert it receives the expected props.
// The pass-through component renders {props.content} so existing tests stay valid.
const mockMarkdownViewerSpy = vi.fn();
vi.mock("@/components/ui/MarkdownViewer", () => ({
  default: (props: { content: string; variant?: string; linkBase?: string; topHeadingLevel?: number }) => {
    mockMarkdownViewerSpy(props);
    return <>{props.content}</>;
  },
}));

vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return {
    ...actual,
    useParams: vi.fn().mockReturnValue({}),
    Link: ({ children, to, ...props }: { children: React.ReactNode; to: string; [key: string]: unknown }) => (
      <a href={to} {...props}>{children}</a>
    ),
  };
});

import { useDocsList, useDocsPage } from "@/hooks/useDocs";
import { useParams } from "react-router";

const mockUseDocsList = useDocsList as ReturnType<typeof vi.fn>;
const mockUseDocsPage = useDocsPage as ReturnType<typeof vi.fn>;
const mockUseParams = useParams as ReturnType<typeof vi.fn>;

const GETTING_STARTED = { slug: "getting-started", title: "Getting Started", content: "## Overview\n\nWelcome." };
const INDEX = [
  { slug: "getting-started", title: "Getting Started", order: 1 },
  { slug: "features", title: "Features", order: 2 },
];

describe("DocsPage", () => {
  beforeEach(() => {
    mockMarkdownViewerSpy.mockReset();
    mockUseParams.mockReset().mockReturnValue({});
    mockUseDocsPage.mockReset().mockReturnValue({ data: undefined, isLoading: false, isError: false });
    mockUseDocsList.mockReset().mockReturnValue({ data: undefined, isLoading: false, isError: false });
    fireEvent.pointerDown(document);
  });

  it("the index and a doc each title themselves once, in the page header", () => {
    mockUseDocsList.mockReturnValue({ data: INDEX, isLoading: false, isError: false });
    const list = renderWithProviders(<DocsPage />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Documentation");
    list.unmount();

    mockUseParams.mockReturnValue({ slug: "getting-started" });
    mockUseDocsPage.mockReturnValue({ data: GETTING_STARTED, isLoading: false, isError: false });
    renderWithProviders(<DocsPage />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    const title = screen.getByRole("heading", { level: 1 });
    expect(title).toHaveTextContent("Getting Started");
    expect(title).toHaveAttribute("data-testid", "docs-page-title");
  });

  it("both views read at the narrow measure", () => {
    const list = renderWithProviders(<DocsPage />);
    expect(document.querySelector("[data-slot=page-shell]")).toHaveClass("max-w-3xl");
    list.unmount();

    mockUseParams.mockReturnValue({ slug: "getting-started" });
    mockUseDocsPage.mockReturnValue({ data: GETTING_STARTED, isLoading: false, isError: false });
    renderWithProviders(<DocsPage />);
    expect(document.querySelector("[data-slot=page-shell]")).toHaveClass("max-w-3xl");
  });

  it("the index's cards rise from their list items, and still lift", () => {
    mockUseDocsList.mockReturnValue({ data: INDEX, isLoading: false, isError: false });
    renderWithProviders(<DocsPage />);
    const items = screen.getAllByTestId("docs-list-item");
    items.forEach((item, i) => {
      const li = item.closest("li")!;
      expect(li).toHaveClass("motion-enter");
      expect(li.style.getPropertyValue("--enter-i")).toBe(String(1 + i));
      expect(item).toHaveClass("hover-lift");
      expect(item).not.toHaveClass("motion-enter");
    });
  });

  describe("list view (no slug)", () => {
    beforeEach(() => {
      mockUseParams.mockReturnValue({});
    });

    it("shows loading skeletons when loading", () => {
      mockUseDocsList.mockReturnValue({ data: undefined, isLoading: true, isError: false });
      renderWithProviders(<DocsPage />);
      expect(document.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    });

    it("renders doc titles as links", () => {
      const docs = [
        { slug: "getting-started", title: "Getting Started", order: 1 },
        { slug: "features", title: "Features", order: 2 },
      ];
      mockUseDocsList.mockReturnValue({ data: docs, isLoading: false, isError: false });
      renderWithProviders(<DocsPage />);
      expect(screen.getByText("Getting Started")).toBeInTheDocument();
      expect(screen.getByText("Features")).toBeInTheDocument();
    });

    it("shows empty state when list is empty", () => {
      mockUseDocsList.mockReturnValue({ data: [], isLoading: false, isError: false });
      renderWithProviders(<DocsPage />);
      expect(screen.getByText(/no documentation pages found/i)).toBeInTheDocument();
      expect(screen.getByTestId("docs-heading")).toBeInTheDocument();
    });

    it("shows error message on fetch failure", () => {
      mockUseDocsList.mockReturnValue({ data: undefined, isLoading: false, isError: true });
      renderWithProviders(<DocsPage />);
      expect(screen.getByText(/failed to load documentation/i)).toBeInTheDocument();
    });

    it("renders description under list item when present", () => {
      const docs = [
        { slug: "getting-started", title: "Getting Started", order: 1, description: "Step-by-step guide." },
        { slug: "features", title: "Features", order: 2 },
      ];
      mockUseDocsList.mockReturnValue({ data: docs, isLoading: false, isError: false });
      renderWithProviders(<DocsPage />);
      expect(screen.getByText("Step-by-step guide.")).toBeInTheDocument();
      // Only the item with a description renders the description element
      expect(screen.queryAllByTestId("docs-list-item-description")).toHaveLength(1);
      // Both items are rendered
      const items = screen.queryAllByTestId("docs-list-item");
      expect(items).toHaveLength(2);
      for (const item of items) {
        expect(item.tagName).toBe("A");
        expect(item).toHaveAttribute("data-slot", "card");
        expect(item).toHaveClass("hover-lift");
      }
    });
  });

  describe("page view (with slug)", () => {
    beforeEach(() => {
      mockUseParams.mockReturnValue({ slug: "getting-started" });
    });

    it("renders page title and content", () => {
      const page = { slug: "getting-started", title: "Getting Started", content: "## Overview\n\nWelcome." };
      mockUseDocsPage.mockReturnValue({ data: page, isLoading: false, isError: false });
      renderWithProviders(<DocsPage />);
      expect(screen.getByTestId("docs-page-title")).toHaveTextContent("Getting Started");
      expect(screen.getByTestId("docs-page-content")).toBeInTheDocument();
    });

    it("shows loading skeletons when loading", () => {
      mockUseDocsPage.mockReturnValue({ data: undefined, isLoading: true, isError: false });
      renderWithProviders(<DocsPage />);
      expect(document.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    });

    it("shows not-found message when page is null", () => {
      mockUseDocsPage.mockReturnValue({ data: null, isLoading: false, isError: false });
      renderWithProviders(<DocsPage />);
      expect(screen.getByTestId("docs-not-found")).toBeInTheDocument();
    });

    it("shows error message on fetch failure, under the one title, with Retry", () => {
      const refetch = vi.fn();
      mockUseDocsPage.mockReturnValue({
        data: undefined,
        isLoading: false,
        isError: true,
        error: new ApiError(500, ""),
        refetch,
      });
      renderWithProviders(<DocsPage />);
      expect(screen.getByTestId("docs-load-error")).toBeInTheDocument();
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Documentation");
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(refetch).toHaveBeenCalledTimes(1);
    });

    it("a failure on a doc the index names keeps that title over the error", () => {
      mockUseDocsList.mockReturnValue({ data: INDEX, isLoading: false, isError: false });
      mockUseDocsPage.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch: vi.fn() });
      renderWithProviders(<DocsPage />);
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Getting Started");
      expect(screen.getByTestId("docs-load-error")).toBeInTheDocument();
    });

    it("a failed refetch keeps the doc on screen", () => {
      mockUseDocsPage.mockReturnValue({ data: GETTING_STARTED, isLoading: false, isError: true, refetch: vi.fn() });
      renderWithProviders(<DocsPage />);
      expect(screen.getByTestId("docs-page-content")).toBeInTheDocument();
      expect(screen.queryByTestId("docs-load-error")).not.toBeInTheDocument();
    });

    it("a doc names the Documentation index above its title", () => {
      mockUseDocsPage.mockReturnValue({ data: GETTING_STARTED, isLoading: false, isError: false });
      renderWithProviders(<DocsPage />);
      const crumb = screen.getByTestId("docs-breadcrumb");
      expect(crumb).toHaveAttribute("href", "/docs");
      expect(crumb).toHaveTextContent("Documentation");
      expect(crumb.closest("[data-slot=page-header-breadcrumb]")).not.toBeNull();
      expect(screen.queryByText("Back to Documentation")).not.toBeInTheDocument();
    });

    it("a missing doc says not found under one h1, never failed", () => {
      mockUseDocsPage.mockReturnValue({ data: null, isLoading: false, isError: false });
      renderWithProviders(<DocsPage />);
      const h1 = screen.getByRole("heading", { level: 1 });
      expect(h1).toHaveAttribute("data-testid", "docs-not-found");
      expect(h1).toHaveTextContent("Documentation page not found");
      expect(screen.queryByTestId("docs-load-error")).not.toBeInTheDocument();
      expect(screen.getByTestId("docs-breadcrumb")).toBeInTheDocument();
    });

    it("the title shows from the index while the doc loads", () => {
      mockUseDocsList.mockReturnValue({ data: INDEX, isLoading: false, isError: false });
      mockUseDocsPage.mockReturnValue({ data: undefined, isLoading: true, isError: false });
      renderWithProviders(<DocsPage />);
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Getting Started");
      expect(document.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    });

    it("a direct link with nothing known yet shows skeletons and no heading", () => {
      mockUseDocsPage.mockReturnValue({ data: undefined, isLoading: true, isError: false });
      mockUseDocsList.mockReturnValue({ data: undefined, isLoading: true, isError: false });
      renderWithProviders(<DocsPage />);
      expect(screen.queryByRole("heading")).not.toBeInTheDocument();
      expect(document.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    });

    it("the pager shows under a loaded doc", () => {
      mockUseDocsList.mockReturnValue({ data: INDEX, isLoading: false, isError: false });
      mockUseDocsPage.mockReturnValue({ data: GETTING_STARTED, isLoading: false, isError: false });
      renderWithProviders(<DocsPage />);
      const content = screen.getByTestId("docs-page-content");
      const pager = screen.getByTestId("docs-pager");
      expect(pager).toBeInTheDocument();
      expect(within(pager).getByTestId("docs-pager-next")).toHaveAttribute("href", "/docs/features");
      expect(content.compareDocumentPosition(pager) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("loading then loaded keeps one mounted page (guard)", () => {
      mockUseDocsPage.mockReturnValue({ data: undefined, isLoading: true, isError: false });
      const { rerender } = renderWithProviders(<DocsPage />);
      const shell = document.querySelector("[data-slot=page-shell]");
      mockUseDocsPage.mockReturnValue({ data: GETTING_STARTED, isLoading: false, isError: false });
      rerender(<DocsPage />);
      expect(document.querySelector("[data-slot=page-shell]")).toBe(shell);
    });

    it("the page rises, then settles", () => {
      mockUseDocsPage.mockReturnValue({ data: GETTING_STARTED, isLoading: false, isError: false });
      renderWithProviders(<DocsPage />);
      expect(document.querySelector("[data-slot=page-shell]")).toHaveAttribute("data-page-enter", "rise");
      expect(screen.getByTestId("docs-page-content")).toHaveClass("motion-enter");
    });

    it("passes linkBase='/docs' to MarkdownViewer", () => {
      const page = { slug: "getting-started", title: "Getting Started", content: "Hello world." };
      mockUseDocsPage.mockReturnValue({ data: page, isLoading: false, isError: false });
      renderWithProviders(<DocsPage />);
      expect(mockMarkdownViewerSpy).toHaveBeenCalledWith(
        expect.objectContaining({ linkBase: "/docs" })
      );
    });

    it("asks MarkdownViewer to put a doc's sections one level under the page title", () => {
      mockUseDocsPage.mockReturnValue({ data: GETTING_STARTED, isLoading: false, isError: false });
      renderWithProviders(<DocsPage />);
      expect(mockMarkdownViewerSpy).toHaveBeenCalledWith(
        expect.objectContaining({ topHeadingLevel: 2 })
      );
    });
  });
});
