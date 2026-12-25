import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import StorySpecPanel from "@/components/roadmap/StorySpecPanel";
import type {
  StoryResponse,
  StorySpecResponse,
  StorySpecVersionSummary,
} from "@/lib/types";

const mockUseStorySpec = vi.fn();
const mockUseStorySpecVersions = vi.fn();
const mockUseStorySpecVersion = vi.fn();

vi.mock("@/hooks/useStorySpec", () => ({
  useStorySpec: (id: string | undefined) => mockUseStorySpec(id),
  useStorySpecVersions: (id: string | undefined) => mockUseStorySpecVersions(id),
  useStorySpecVersion: (id: string | undefined, v: number | null) => mockUseStorySpecVersion(id, v),
}));

// Stands in for the real renderer so the test can see exactly what content was handed to it.
vi.mock("@/components/ui/MarkdownViewer", () => ({
  default: ({
    content,
    variant,
    headingLevel,
  }: {
    content: string;
    variant?: string;
    headingLevel?: number;
  }) => (
    <div data-testid="markdown-viewer" data-variant={variant} data-heading-level={headingLevel}>
      {content}
    </div>
  ),
}));

function makeStory(overrides: Partial<StoryResponse> = {}): StoryResponse {
  return {
    id: "story-1",
    epicId: "epic-1",
    title: "Checkout",
    description: "desc",
    stage: "backlog",
    priority: "medium",
    targetDate: null,
    readiness: null,
    readyTaskCount: null,
    progress: { totalTasks: 0, doneTasks: 0, startedTasks: 0 },
    createdAt: "2026-10-01T00:00:00Z",
    updatedAt: "2026-10-01T00:00:00Z",
    specVersion: null,
    specUnderRevision: false,
    openDesignRunId: null,
    ...overrides,
  };
}

function makeSpec(overrides: Partial<StorySpecResponse> = {}): StorySpecResponse {
  return {
    storyId: "story-1",
    version: 2,
    content: "## Approach\nShip it in two Tasks.",
    approvedAt: "2026-10-20T00:00:00Z",
    runId: "design-run-2",
    ...overrides,
  };
}

const versions: StorySpecVersionSummary[] = [
  { version: 1, approvedAt: "2026-10-10T00:00:00Z", runId: "design-run-1" },
  { version: 2, approvedAt: "2026-10-20T00:00:00Z", runId: "design-run-2" },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockUseStorySpec.mockReturnValue({ data: null, isLoading: false, isError: false });
  mockUseStorySpecVersions.mockReturnValue({ data: [] });
  mockUseStorySpecVersion.mockReturnValue({ data: undefined, isLoading: false });
});

describe("StorySpecPanel", () => {
  describe("with no spec", () => {
    it("offers no Design button and shows no spec content", () => {
      renderWithProviders(<StorySpecPanel story={makeStory()} />);

      expect(screen.getByTestId("story-spec-panel")).toBeInTheDocument();
      expect(screen.queryByTestId("story-spec-design-button")).not.toBeInTheDocument();
      expect(screen.getByTestId("story-spec-empty")).toHaveTextContent(
        "No spec yet. A story run records one when it finishes."
      );
      expect(screen.queryByTestId("markdown-viewer")).not.toBeInTheDocument();
      expect(screen.queryByTestId("story-spec-version-select")).not.toBeInTheDocument();
    });

    it("does not ask the server for a spec the Story says it does not have", () => {
      renderWithProviders(<StorySpecPanel story={makeStory()} />);

      expect(mockUseStorySpec).toHaveBeenCalledWith(undefined);
    });

    it("still shows the empty state while a story run is open", () => {
      renderWithProviders(
        <StorySpecPanel
          story={makeStory({
            openDesignRunId: "story-run-1",
            latestRun: { id: "story-run-1", status: "running" },
          })}
        />
      );

      expect(screen.getByTestId("story-spec-empty")).toBeInTheDocument();
    });
  });

  describe("with a spec", () => {
    beforeEach(() => {
      mockUseStorySpec.mockReturnValue({ data: makeSpec(), isLoading: false, isError: false });
      mockUseStorySpecVersions.mockReturnValue({ data: versions });
    });

    it("Spec is an h2 section heading holding the version select, with no divider", () => {
      renderWithProviders(<StorySpecPanel story={makeStory({ specVersion: 2 })} />);

      const heading = screen.getByRole("heading", { level: 2, name: "Spec" });
      const row = heading.closest('[data-slot="section-heading-row"]') as HTMLElement;
      expect(row).toContainElement(screen.getByTestId("story-spec-version-select"));
      expect(screen.getByTestId("story-spec-panel").className).not.toContain("border-t");
    });

    it("renders the current spec through MarkdownViewer", () => {
      renderWithProviders(<StorySpecPanel story={makeStory({ specVersion: 2 })} />);

      expect(mockUseStorySpec).toHaveBeenCalledWith("story-1");
      expect(screen.getByTestId("markdown-viewer")).toHaveTextContent("Ship it in two Tasks.");
      expect(screen.queryByTestId("story-spec-design-button")).not.toBeInTheDocument();
    });

    it("links the run that produced the version on screen", () => {
      renderWithProviders(<StorySpecPanel story={makeStory({ specVersion: 2 })} />);

      expect(screen.getByTestId("story-spec-run-link")).toHaveAttribute("href", "/runs/design-run-2");
      expect(screen.getByTestId("story-spec-run-link")).toHaveTextContent("run");
    });

    it("the spec reads as page text, its headings under the Spec h2", () => {
      renderWithProviders(<StorySpecPanel story={makeStory({ specVersion: 2 })} />);

      const viewer = screen.getByTestId("markdown-viewer");
      expect(viewer).toHaveAttribute("data-variant", "body");
      expect(viewer).toHaveAttribute("data-heading-level", "3");
      expect(screen.getByTestId("story-spec-panel").querySelector("[data-slot=card]")).toBeNull();
    });

    it("the section adds no top padding of its own", () => {
      renderWithProviders(<StorySpecPanel story={makeStory({ specVersion: 2 })} />);

      expect(screen.getByTestId("story-spec-panel").className).not.toContain("pt-4");
    });

    it("a failed spec load says so with Retry", async () => {
      const user = userEvent.setup();
      const refetch = vi.fn();
      mockUseStorySpec.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch });
      renderWithProviders(<StorySpecPanel story={makeStory({ specVersion: 2 })} />);

      expect(screen.getByTestId("story-spec-error")).toHaveTextContent("Failed to load the Story spec.");
      await user.click(screen.getByRole("button", { name: "Retry" }));
      expect(refetch).toHaveBeenCalledOnce();
    });

    it("a failed older version says so with Retry", async () => {
      const user = userEvent.setup();
      const refetch = vi.fn();
      mockUseStorySpecVersion.mockImplementation((_id: string | undefined, v: number | null) =>
        v === 1 ? { data: undefined, isLoading: false, isError: true, refetch } : { data: undefined, isLoading: false }
      );
      renderWithProviders(<StorySpecPanel story={makeStory({ specVersion: 2 })} />);

      await user.click(screen.getByTestId("story-spec-version-select"));
      await user.click(screen.getByTestId("story-spec-version-option-1"));

      expect(screen.getByTestId("story-spec-version-error")).toHaveTextContent("Failed to load spec v1.");
      await user.click(screen.getByRole("button", { name: "Retry" }));
      expect(refetch).toHaveBeenCalledOnce();
    });

    it("shows an older version once it is picked", async () => {
      const user = userEvent.setup();
      mockUseStorySpecVersion.mockImplementation((_id: string | undefined, v: number | null) =>
        v === 1
          ? { data: makeSpec({ version: 1, content: "The first draft", runId: "design-run-1" }), isLoading: false }
          : { data: undefined, isLoading: false }
      );
      renderWithProviders(<StorySpecPanel story={makeStory({ specVersion: 2 })} />);

      expect(screen.getByTestId("story-spec-version-select")).toHaveTextContent("v2");
      await user.click(screen.getByTestId("story-spec-version-select"));
      await user.click(screen.getByTestId("story-spec-version-option-1"));

      expect(mockUseStorySpecVersion).toHaveBeenLastCalledWith("story-1", 1);
      expect(screen.getByTestId("markdown-viewer")).toHaveTextContent("The first draft");
      expect(screen.getByTestId("story-spec-run-link")).toHaveAttribute("href", "/runs/design-run-1");
    });

    it("follows a newer approval after the current version was picked", async () => {
      const user = userEvent.setup();
      const { rerender } = renderWithProviders(<StorySpecPanel story={makeStory({ specVersion: 2 })} />);

      await user.click(screen.getByTestId("story-spec-version-select"));
      await user.click(screen.getByTestId("story-spec-version-option-2"));
      expect(mockUseStorySpecVersion).toHaveBeenLastCalledWith("story-1", null);

      mockUseStorySpec.mockReturnValue({
        data: makeSpec({ version: 3, content: "The third draft", runId: "design-run-3" }),
        isLoading: false,
        isError: false,
      });
      rerender(<StorySpecPanel story={makeStory({ specVersion: 3 })} />);

      expect(screen.getByTestId("markdown-viewer")).toHaveTextContent("The third draft");
      expect(screen.getByTestId("story-spec-version-select")).toHaveTextContent("v3 (current)");
    });
  });
});
