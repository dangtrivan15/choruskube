import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import EpicBoardCard from "@/components/roadmap/EpicBoardCard";
import type { EpicResponse, StoryResponse } from "@/lib/types";

vi.mock("@/lib/api", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")),
  api: {
    get: vi.fn(),
    getPage: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

import { api } from "@/lib/api";

const mockApi = api as unknown as {
  get: ReturnType<typeof vi.fn>;
};

function makeEpic(overrides: Partial<EpicResponse> = {}): EpicResponse {
  return {
    id: "epic-1",
    title: "Add dark mode",
    description: "Add a dark theme",
    motivation: null,
    stage: "backlog",
    priority: "medium",
    targetDate: null,
    progress: { totalTasks: 3, doneTasks: 1, startedTasks: 1 },
    softwareProject: { id: "r1", type: "git_repo", name: "backend-api" },
    repos: [],
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    readyItemCount: 0,
    milestone: null,
    ...overrides,
  };
}

function makeStory(overrides: Partial<StoryResponse> = {}): StoryResponse {
  return {
    id: "story-1",
    epicId: "epic-1",
    title: "Dark theme toggle",
    description: "desc",
    stage: "backlog",
    priority: "medium",
    targetDate: null,
    readiness: null,
    readyTaskCount: null,
    progress: { totalTasks: 2, doneTasks: 1, startedTasks: 1 },
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    specVersion: null,
    specUnderRevision: false,
    openDesignRunId: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockApi.get.mockReset();
});

describe("EpicBoardCard", () => {
  it("renders the title and 'X of Y tasks complete' progress", () => {
    renderWithProviders(<EpicBoardCard epic={makeEpic()} />);
    expect(screen.getByTestId("epic-board-card-title")).toHaveTextContent("Add dark mode");
    expect(screen.getByTestId("epic-board-card-progress")).toHaveTextContent(
      "1 of 3 tasks complete"
    );
  });

  it("renders the readyItemCount badge with the correct count next to the progress figure", () => {
    renderWithProviders(<EpicBoardCard epic={makeEpic({ readyItemCount: 2 })} />);
    expect(screen.getByTestId("epic-board-card-ready-count")).toHaveTextContent("2 ready");
  });

  it("does not render the readyItemCount badge when there are no ready items", () => {
    renderWithProviders(<EpicBoardCard epic={makeEpic({ readyItemCount: 0 })} />);
    expect(screen.queryByTestId("epic-board-card-ready-count")).not.toBeInTheDocument();
  });

  it("does not fetch stories until expanded", () => {
    renderWithProviders(<EpicBoardCard epic={makeEpic()} />);
    expect(mockApi.get).not.toHaveBeenCalled();
    expect(screen.queryByTestId("epic-board-card-stories")).not.toBeInTheDocument();
  });

  it("expanding shows Story rows with their own mini progress", async () => {
    mockApi.get.mockResolvedValue([makeStory()]);
    renderWithProviders(<EpicBoardCard epic={makeEpic()} />);
    const user = userEvent.setup();

    await user.click(screen.getByTestId("epic-board-card-expand"));

    await waitFor(() => expect(screen.getByTestId("epic-board-card-story")).toBeInTheDocument());
    expect(screen.getByTestId("epic-board-card-story")).toHaveTextContent("Dark theme toggle");
    expect(screen.getByTestId("epic-board-card-story-progress")).toHaveTextContent("1/2");
    expect(mockApi.get).toHaveBeenCalledWith("/epics/epic-1/stories");
  });

  it("shows a blocked badge on a Story whose readiness is BLOCKED", async () => {
    mockApi.get.mockResolvedValue([makeStory({ readiness: "BLOCKED" })]);
    renderWithProviders(<EpicBoardCard epic={makeEpic()} />);
    const user = userEvent.setup();

    await user.click(screen.getByTestId("epic-board-card-expand"));

    await waitFor(() => expect(screen.getByTestId("epic-board-card-story-blocked")).toBeInTheDocument());
  });

  it("does not show a blocked badge on a Story whose readiness is READY", async () => {
    mockApi.get.mockResolvedValue([makeStory({ readiness: "READY" })]);
    renderWithProviders(<EpicBoardCard epic={makeEpic()} />);
    const user = userEvent.setup();

    await user.click(screen.getByTestId("epic-board-card-expand"));

    await waitFor(() => expect(screen.getByTestId("epic-board-card-story")).toBeInTheDocument());
    expect(screen.queryByTestId("epic-board-card-story-blocked")).not.toBeInTheDocument();
  });

  it("collapsing hides Stories, and re-expanding reuses the cached query (fetched once)", async () => {
    mockApi.get.mockResolvedValue([makeStory()]);
    renderWithProviders(<EpicBoardCard epic={makeEpic()} />);
    const user = userEvent.setup();

    // Expand
    await user.click(screen.getByTestId("epic-board-card-expand"));
    await waitFor(() => expect(screen.getByTestId("epic-board-card-story")).toBeInTheDocument());
    expect(mockApi.get).toHaveBeenCalledTimes(1);

    // Collapse
    await user.click(screen.getByTestId("epic-board-card-expand"));
    expect(screen.queryByTestId("epic-board-card-stories")).not.toBeInTheDocument();

    // Re-expand — no duplicate fetch, cache is reused.
    await user.click(screen.getByTestId("epic-board-card-expand"));
    await waitFor(() => expect(screen.getByTestId("epic-board-card-story")).toBeInTheDocument());
    expect(mockApi.get).toHaveBeenCalledTimes(1);
  });

  // --- Focus wiring ---

  it("isFocused applies the highlight styling", () => {
    renderWithProviders(<EpicBoardCard epic={makeEpic()} isFocused />);
    expect(screen.getByTestId("epic-board-card")).toHaveAttribute("data-focused", "true");
    expect(screen.getByTestId("epic-board-card").className).toMatch(/ring-2/);
  });

  it("a focused card's ring is offset in the canvas tone", () => {
    renderWithProviders(<EpicBoardCard epic={makeEpic()} isFocused />);
    const cls = screen.getByTestId("epic-board-card").className;
    expect(cls).toMatch(/ring-offset-2/);
    expect(cls).toMatch(/ring-offset-card/);
    expect(cls).not.toMatch(/ring-offset-1/);
  });

  it("does not apply the highlight styling when isFocused is false/omitted", () => {
    renderWithProviders(<EpicBoardCard epic={makeEpic()} />);
    expect(screen.getByTestId("epic-board-card")).toHaveAttribute("data-focused", "false");
  });

  it("clicking the card body calls onFocus with the Epic's id", async () => {
    const onFocus = vi.fn();
    renderWithProviders(<EpicBoardCard epic={makeEpic({ id: "epic-9" })} onFocus={onFocus} />);
    const user = userEvent.setup();

    // The progress line, not the title: the title is a Link to the detail page and deliberately
    // stops the click, so it is the one part of the card body that must NOT reach onFocus.
    await user.click(screen.getByTestId("epic-board-card-progress"));

    expect(onFocus).toHaveBeenCalledWith("epic-9");
  });

  it("title links to the Epic detail page", () => {
    renderWithProviders(<EpicBoardCard epic={makeEpic({ id: "epic-42" })} />);
    expect(screen.getByTestId("epic-board-card-title")).toHaveAttribute(
      "href",
      "/roadmap/epics/epic-42"
    );
  });

  it("title keeps pointerdown away from the card, so no drag can start on the link", () => {
    // Not a style choice — a correctness one, and the reason is easy to talk yourself out of.
    // A drag holds the cursor at a fixed point within the card, so a drag begun on the title also
    // ENDS on it, and dnd-kit's post-drag click suppression is `stopPropagation` on a capture-phase
    // document listener: that hides the click from React but leaves an `<a href>`'s default action
    // intact, so the drop navigates away. Letting the press through here costs the drag entirely.
    const onPointerDown = vi.fn();
    renderWithProviders(
      <div onPointerDown={onPointerDown}>
        <EpicBoardCard epic={makeEpic()} />
      </div>
    );

    const title = screen.getByTestId("epic-board-card-title");
    // Suppresses the browser's own link-drag, which `stopPropagation` alone would not.
    expect(title).toHaveAttribute("draggable", "false");

    fireEvent.pointerDown(title);
    expect(onPointerDown).not.toHaveBeenCalled();

    // The badge row is the grab surface the e2e drag helpers measure from; it must stay clear.
    fireEvent.pointerDown(screen.getByTestId("epic-board-card-progress"));
    expect(onPointerDown).toHaveBeenCalled();
  });

  it("clicking the title navigates without also focusing the card", async () => {
    const onFocus = vi.fn();
    renderWithProviders(<EpicBoardCard epic={makeEpic({ id: "epic-9" })} onFocus={onFocus} />);
    const user = userEvent.setup();

    await user.click(screen.getByTestId("epic-board-card-title"));

    // Both handlers firing would navigate to the detail page and then let the card's onFocus
    // rewrite that fresh location's query string — `/roadmap/epics/epic-9?epic=epic-9`.
    expect(onFocus).not.toHaveBeenCalled();
  });

  it("clicking the expand chevron does not call onFocus", async () => {
    const onFocus = vi.fn();
    renderWithProviders(<EpicBoardCard epic={makeEpic()} onFocus={onFocus} />);
    const user = userEvent.setup();

    await user.click(screen.getByTestId("epic-board-card-expand"));

    expect(onFocus).not.toHaveBeenCalled();
  });

  it("initiallyExpanded renders the Story list open on mount with no click, and fetches Stories immediately", async () => {
    mockApi.get.mockResolvedValue([makeStory()]);
    renderWithProviders(<EpicBoardCard epic={makeEpic()} initiallyExpanded />);

    // Inverse of "does not fetch stories until expanded": fetch happens without any user
    // interaction at all.
    await waitFor(() => expect(mockApi.get).toHaveBeenCalledWith("/epics/epic-1/stories"));
    expect(screen.getByTestId("epic-board-card-stories")).toBeInTheDocument();
  });

  it("lifts at rest and expands with a Button", () => {
    renderWithProviders(<EpicBoardCard epic={makeEpic()} />);
    expect(screen.getByTestId("epic-board-card").className).toContain("hover-lift");
    expect(screen.getByTestId("epic-board-card-expand")).toHaveAttribute("data-slot", "button");
  });

  it("Story rows are plain list items, not nested cards", async () => {
    mockApi.get.mockResolvedValue([makeStory()]);
    renderWithProviders(<EpicBoardCard epic={makeEpic()} initiallyExpanded />);
    const row = await screen.findByTestId("epic-board-card-story");
    expect(row.tagName).toBe("LI");
    expect(row).not.toHaveAttribute("data-slot", "card");
    expect(row.className).not.toMatch(/\bbg-/);
  });

  it("the card's facts sit on one meta line: priority, progress, ready", () => {
    renderWithProviders(<EpicBoardCard epic={makeEpic({ readyItemCount: 2 })} />);
    const items = within(screen.getByTestId("epic-board-card-meta")).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(within(items[0]).getByTestId("epic-board-card-priority")).toBeInTheDocument();
    expect(within(items[1]).getByTestId("epic-board-card-progress")).toBeInTheDocument();
    expect(within(items[2]).getByTestId("epic-board-card-ready-count")).toBeInTheDocument();
  });

  it("an unknown priority leaves no stray dot", () => {
    renderWithProviders(
      <EpicBoardCard epic={makeEpic({ priority: "urgent" as EpicResponse["priority"], readyItemCount: 0 })} />,
    );
    const meta = screen.getByTestId("epic-board-card-meta");
    expect(within(meta).getAllByRole("listitem")).toHaveLength(1);
    expect(meta.querySelectorAll('[data-slot="meta-line-dot"]')).toHaveLength(0);
  });

  it("a failed Story load says so with Retry, and Retry refetches", async () => {
    mockApi.get.mockRejectedValueOnce(new Error("boom")).mockResolvedValue([makeStory()]);
    renderWithProviders(<EpicBoardCard epic={makeEpic()} initiallyExpanded />);

    const error = await screen.findByTestId("epic-board-card-stories-error");
    expect(error).toHaveTextContent("Failed to load stories.");

    await userEvent.setup().click(within(error).getByRole("button", { name: "Retry" }));

    expect(await screen.findByTestId("epic-board-card-story")).toHaveTextContent("Dark theme toggle");
    expect(screen.queryByTestId("epic-board-card-stories-error")).not.toBeInTheDocument();
  });

  it("an Epic with no Stories says so", async () => {
    mockApi.get.mockResolvedValue([]);
    renderWithProviders(<EpicBoardCard epic={makeEpic()} initiallyExpanded />);
    expect(await screen.findByText("No stories yet.")).toBeInTheDocument();
  });

  it("focusedStoryId matching a loaded Story highlights that row only", async () => {
    mockApi.get.mockResolvedValue([
      makeStory({ id: "story-a", title: "Story A" }),
      makeStory({ id: "story-b", title: "Story B" }),
    ]);
    renderWithProviders(<EpicBoardCard epic={makeEpic()} initiallyExpanded focusedStoryId="story-b" />);

    await waitFor(() => expect(screen.getAllByTestId("epic-board-card-story")).toHaveLength(2));
    const rows = screen.getAllByTestId("epic-board-card-story");
    const rowA = rows.find((r) => r.getAttribute("data-story-id") === "story-a")!;
    const rowB = rows.find((r) => r.getAttribute("data-story-id") === "story-b")!;

    expect(rowA).toHaveAttribute("data-focused", "false");
    expect(rowB).toHaveAttribute("data-focused", "true");
  });

  it("a focusedStoryId matching no loaded Story highlights nothing and does not throw", async () => {
    mockApi.get.mockResolvedValue([makeStory({ id: "story-a", title: "Story A" })]);

    expect(() =>
      renderWithProviders(
        <EpicBoardCard epic={makeEpic()} initiallyExpanded focusedStoryId="story-does-not-exist" />,
      ),
    ).not.toThrow();

    await waitFor(() => expect(screen.getByTestId("epic-board-card-story")).toBeInTheDocument());
    expect(screen.getByTestId("epic-board-card-story")).toHaveAttribute("data-focused", "false");
  });

  it("cardRef receives the underlying Card DOM node, and dnd-kit's drag wiring is unaffected", () => {
    const cardRef = vi.fn();
    renderWithProviders(<EpicBoardCard epic={makeEpic()} cardRef={cardRef} />);

    expect(cardRef).toHaveBeenCalledWith(expect.any(HTMLElement));

    // Regression coverage for the merged-ref change: dnd-kit's own `attributes` (spread onto the
    // same Card element) must still land on the DOM node, not get clobbered by the ref merge.
    const card = screen.getByTestId("epic-board-card");
    expect(card).toHaveAttribute("aria-roledescription", "draggable");
    expect(card).toHaveAttribute("tabindex", "0");
  });

  it("hovering the title shows the full title", async () => {
    const user = userEvent.setup();
    const epic = makeEpic({ title: "A very long epic title that would otherwise be truncated" });
    renderWithProviders(<EpicBoardCard epic={epic} />);

    await user.hover(screen.getByTestId("epic-board-card-title"));

    await waitFor(() => {
      expect(
        screen.getAllByText("A very long epic title that would otherwise be truncated").length,
      ).toBeGreaterThanOrEqual(2);
    });
  });
});
