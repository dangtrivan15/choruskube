import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import RoadmapTimelinePage from "@/pages/RoadmapTimelinePage";
import RoadmapPage from "@/pages/RoadmapPage";
import type { RoadmapTimelineResponse } from "@/lib/types";

// Spies on every `useSearchParams()` call in the rendered tree (RoadmapTimelinePage's own call —
// this file doesn't mock react-router's other exports, so `MemoryRouter`/`Link`/etc. still behave
// normally). `latestSearch` captures the *raw* `URLSearchParams#toString()` output on every
// render, so a regression that writes the literal string "story=undefined" into the URL (see
// roadmapFocus.ts's focusToSearchParamsInit doc comment) is caught by asserting against the
// string itself, not just the parsed `parseFocusParams` result.
const searchParamsSpy = vi.hoisted(() => ({
  calls: [] as Array<{ init: unknown; options: unknown }>,
  latestSearch: "",
  // The app's data router commits a search-param change in a transition, after the page's own state.
  defer: false,
}));
vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return {
    ...actual,
    useSearchParams: (...args: Parameters<typeof actual.useSearchParams>) => {
      const [params, setParams] = actual.useSearchParams(...args);
      searchParamsSpy.latestSearch = params.toString();
      const spiedSetParams: typeof setParams = (init, options) => {
        searchParamsSpy.calls.push({ init, options });
        if (searchParamsSpy.defer) setTimeout(() => setParams(init, options), 0);
        else setParams(init, options);
      };
      return [params, spiedSetParams];
    },
  };
});

// STOMP client double — mirrors useRoadmapSubscription.test.ts's MockClient so the STOMP-driven
// refetch case below can simulate an inbound `roadmap-items` message end to end, through the
// *real* useRoadmapSubscription/useRoadmapTimeline hooks (neither is mocked in this file).
const mockSubscribe = vi.fn();
const mockActivate = vi.fn();
const mockDeactivate = vi.fn();

vi.mock("@stomp/stompjs", () => {
  class MockClient {
    subscribe = mockSubscribe;
    activate: () => void;
    deactivate = mockDeactivate;
    private onConnect?: () => void;

    constructor(opts: { onConnect?: () => void }) {
      this.onConnect = opts.onConnect;
      this.activate = mockActivate.mockImplementation(() => {
        if (this.onConnect) this.onConnect();
      });
    }
  }
  return { Client: MockClient };
});

vi.mock("@/lib/api", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")),
  api: {
    get: vi.fn(),
    getPage: vi.fn().mockResolvedValue({ content: [], totalElements: 0, totalPages: 0, number: 0 }),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

import { api } from "@/lib/api";

const mockApi = api as unknown as {
  get: ReturnType<typeof vi.fn>;
  getPage: ReturnType<typeof vi.fn>;
};

// Real ReactFlow rendering is irrelevant to what this file tests (the page's data fetching,
// empty-state branching, focus wiring, and STOMP-driven refetch) — same rationale
// RoadmapGraphPage.test.tsx gives for stubbing out RoadmapGraph. Render each Epic lane / Story
// marker as a clickable element so assertions can query by content and simulate a lane/marker
// click via `onFocusChange`, the same way RoadmapGraphPage.test.tsx's mock RoadmapGraph exposes a
// `mock-select-<id>` button per node.
const timelineRenders: Array<{ inset: number | undefined; animate: boolean | undefined; focused: string }> = [];
vi.mock("@/components/roadmap/RoadmapTimeline", () => ({
  default: ({
    data,
    focusedEpicId,
    focusedStoryId,
    onFocusChange,
    insetRight,
    compact,
    animateRefit,
  }: {
    data: RoadmapTimelineResponse;
    focusedEpicId?: string;
    focusedStoryId?: string;
    onFocusChange?: (epicId: string, storyId?: string) => void;
    insetRight?: number;
    compact?: boolean;
    animateRefit?: boolean;
  }) => {
    timelineRenders.push({ inset: insetRight, animate: animateRefit, focused: focusedStoryId ?? focusedEpicId ?? "" });
    return (
      <div
        data-testid="mock-roadmap-timeline"
        data-focused-epic={focusedEpicId ?? ""}
        data-focused-story={focusedStoryId ?? ""}
        data-inset={String(insetRight ?? "")}
        data-compact={compact ? "true" : "false"}
      >
        {data.epics.map((epic) => (
          <div key={epic.id} data-testid="mock-timeline-lane" data-stalled={String(epic.stalled)}>
            <button data-testid={`mock-focus-lane-${epic.id}`} onClick={() => onFocusChange?.(epic.id)}>
              {epic.title}
            </button>
            {epic.stories.map((story) => (
              <button
                key={story.id}
                data-testid={`mock-focus-story-${story.id}`}
                data-readiness={story.readiness}
                data-stalled={String(story.stalled)}
                onClick={() => onFocusChange?.(epic.id, story.id)}
              >
                {story.title}
              </button>
            ))}
          </div>
        ))}
      </div>
    );
  },
}));

// RoadmapPage's own data hook, mocked the same way RoadmapPage.test.tsx mocks it — this file
// only needs the Timeline nav link's href, not epic-list behavior.
const mockUseEpics = vi.fn();
vi.mock("@/hooks/useEpics", () => ({
  useEpics: (...args: unknown[]) => mockUseEpics(...args),
  useCreateEpic: () => ({ mutate: vi.fn(), isPending: false, isError: false, reset: vi.fn() }),
}));
vi.mock("@/hooks/useSoftwareProjects", () => ({
  useSoftwareProjects: () => ({ data: [] }),
}));

// One knob for all three tiers: `useMobileBreakpoint` reads the same module.
let mockTier: "phone" | "tablet" | "desktop" = "desktop";
vi.mock("@/hooks/useMediaQuery", () => ({
  MOBILE_QUERY: "(max-width: 767px)",
  DOCKED_PANEL_QUERY: "(min-width: 1024px)",
  useMediaQuery: (query: string) => {
    if (query === "(max-width: 767px)") return mockTier === "phone";
    if (query === "(min-width: 1024px)") return mockTier === "desktop";
    return false;
  },
}));

function makeResponse(overrides: { readiness?: "READY" | "BLOCKED"; storyStalled?: boolean; epicStalled?: boolean } = {}): RoadmapTimelineResponse {
  return {
    epics: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        title: "Add dark mode",
        stage: "in_progress",
        priority: "medium",
        createdAt: "2026-04-01T00:00:00Z",
        updatedAt: "2026-04-01T00:00:00Z",
        stalled: overrides.epicStalled ?? false,
        milestone: null,
        stories: [
          {
            id: "22222222-2222-4222-8222-111111111111",
            epicId: "11111111-1111-4111-8111-111111111111",
            title: "Dark theme toggle",
            stage: "backlog",
            priority: "medium",
            createdAt: "2026-04-01T00:00:00Z",
            updatedAt: "2026-04-01T00:00:00Z",
            readiness: overrides.readiness ?? "READY",
            stalled: overrides.storyStalled ?? false,
          },
        ],
      },
    ],
  };
}

/** Serves the timeline, and a one-step blocking chain for any BLOCKED Story the panel opens. */
function serve(response: RoadmapTimelineResponse) {
  mockApi.get.mockImplementation((path: string) =>
    Promise.resolve(
      path === "/roadmap/timeline"
        ? response
        : { itemType: "story", itemId: "22222222-2222-4222-8222-111111111111", title: "Dark theme toggle", status: "backlog", readiness: "BLOCKED", blockedBy: [], truncated: false },
    ),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockApi.get.mockReset();
  searchParamsSpy.calls = [];
  searchParamsSpy.latestSearch = "";
  searchParamsSpy.defer = false;
  mockApi.getPage.mockResolvedValue({ content: [], totalElements: 0, totalPages: 0, number: 0 });
  mockUseEpics.mockReturnValue({
    data: { content: [], totalElements: 0, totalPages: 1, number: 0, size: 20, first: true, last: true, empty: true },
    isLoading: false,
  });
  mockTier = "desktop";
  timelineRenders.length = 0;
  // Input modality is module state: start every test from a pointer.
  fireEvent.pointerDown(document);
});

describe("RoadmapTimelinePage", () => {
  it("renders a lane and marker for each Epic/Story returned by the timeline fetch", async () => {
    mockApi.get.mockResolvedValue(makeResponse());

    renderWithProviders(<RoadmapTimelinePage />);

    await waitFor(() => expect(screen.getByTestId("mock-roadmap-timeline")).toBeInTheDocument());
    expect(screen.getAllByTestId("mock-timeline-lane")).toHaveLength(1);
    expect(screen.getByText("Add dark mode")).toBeInTheDocument();
    expect(screen.getByText("Dark theme toggle")).toBeInTheDocument();
  });

  it("propagates readiness and stalled fields from the fetched response through to the rendered nodes", async () => {
    mockApi.get.mockResolvedValue(makeResponse({ readiness: "BLOCKED", storyStalled: true, epicStalled: true }));

    renderWithProviders(<RoadmapTimelinePage />);

    await waitFor(() => expect(screen.getByTestId("mock-focus-story-22222222-2222-4222-8222-111111111111")).toBeInTheDocument());
    expect(screen.getByTestId("mock-focus-story-22222222-2222-4222-8222-111111111111")).toHaveAttribute("data-readiness", "BLOCKED");
    expect(screen.getByTestId("mock-focus-story-22222222-2222-4222-8222-111111111111")).toHaveAttribute("data-stalled", "true");
    expect(screen.getByTestId("mock-timeline-lane")).toHaveAttribute("data-stalled", "true");
  });

  it("renders the dedicated zero-Epics empty state instead of a blank canvas", async () => {
    mockApi.get.mockResolvedValue({ epics: [] });

    renderWithProviders(<RoadmapTimelinePage />);

    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-empty")).toBeInTheDocument());
    expect(screen.queryByTestId("mock-roadmap-timeline")).not.toBeInTheDocument();
  });

  it("a roadmap-items STOMP event triggers a refetch of the timeline query", async () => {
    mockApi.get.mockResolvedValue(makeResponse());

    renderWithProviders(<RoadmapTimelinePage />);
    await waitFor(() => expect(mockApi.get).toHaveBeenCalledTimes(1));

    const subscribeCallback = mockSubscribe.mock.calls[0][1];
    subscribeCallback({
      body: JSON.stringify({ itemType: "epic_changed", itemId: "11111111-1111-4111-8111-111111111111", status: "in_progress" }),
    });

    await waitFor(() => expect(mockApi.get).toHaveBeenCalledTimes(2));
    expect(mockApi.get).toHaveBeenCalledWith("/roadmap/timeline");
  });

  it("RoadmapPage's Timeline view button points at /roadmap/timeline", () => {
    renderWithProviders(<RoadmapPage />);

    expect(screen.getByTestId("roadmap-view-timeline")).toHaveAttribute("href", "/roadmap/timeline");
  });

  // --- Focus / RoadmapViewControls wiring ---

  it("reads the epic query param and passes it to RoadmapTimeline as focusedEpicId", async () => {
    mockApi.get.mockResolvedValue(makeResponse());

    renderWithProviders(<RoadmapTimelinePage />, { initialEntries: ["/roadmap/timeline?epic=11111111-1111-4111-8111-111111111111"] });

    await waitFor(() => expect(screen.getByTestId("mock-roadmap-timeline")).toBeInTheDocument());
    expect(screen.getByTestId("mock-roadmap-timeline")).toHaveAttribute("data-focused-epic", "11111111-1111-4111-8111-111111111111");
  });

  it("clicking a Story marker updates the URL via history replace, not push", async () => {
    mockApi.get.mockResolvedValue(makeResponse());
    const user = userEvent.setup();

    renderWithProviders(<RoadmapTimelinePage />);
    await waitFor(() => expect(screen.getByTestId("mock-focus-story-22222222-2222-4222-8222-111111111111")).toBeInTheDocument());

    await user.click(screen.getByTestId("mock-focus-story-22222222-2222-4222-8222-111111111111"));

    await waitFor(() => expect(searchParamsSpy.latestSearch).toBe("epic=11111111-1111-4111-8111-111111111111&story=22222222-2222-4222-8222-111111111111"));
    expect(searchParamsSpy.calls[searchParamsSpy.calls.length - 1]?.options).toEqual({ replace: true });
  });

  it("clicking an Epic lane (no Story) writes exactly ?epic=..., with no story key at all", async () => {
    mockApi.get.mockResolvedValue(makeResponse());
    const user = userEvent.setup();

    renderWithProviders(<RoadmapTimelinePage />, { initialEntries: ["/roadmap/timeline?epic=11111111-1111-4111-8111-111111111111&story=22222222-2222-4222-8222-111111111111"] });
    await waitFor(() => expect(screen.getByTestId("mock-focus-lane-11111111-1111-4111-8111-111111111111")).toBeInTheDocument());

    await user.click(screen.getByTestId("mock-focus-lane-11111111-1111-4111-8111-111111111111"));

    // Asserts the literal search string, not just the parsed value — a regression that writes
    // `story=undefined` instead of dropping the key would still parse to `{ epicId: "11111111-1111-4111-8111-111111111111" }`.
    await waitFor(() => expect(searchParamsSpy.latestSearch).toBe("epic=11111111-1111-4111-8111-111111111111"));
    expect(searchParamsSpy.latestSearch).not.toContain("story");
  });

  it("with no query params, the header's Graph action is disabled", async () => {
    mockApi.get.mockResolvedValue(makeResponse());

    renderWithProviders(<RoadmapTimelinePage />);

    await waitFor(() => expect(screen.getByTestId("mock-roadmap-timeline")).toBeInTheDocument());
    expect(screen.getByTestId("roadmap-graph-action")).toBeDisabled();
  });

  it("an epic/story param matching no loaded Epic/Story renders exactly like the no-focus case — no throw, no blank canvas, Graph stays disabled", async () => {
    mockApi.get.mockResolvedValue(makeResponse());

    renderWithProviders(<RoadmapTimelinePage />, {
      initialEntries: ["/roadmap/timeline?epic=does-not-exist&story=does-not-exist-either"],
    });

    await waitFor(() => expect(screen.getByTestId("mock-roadmap-timeline")).toBeInTheDocument());
    expect(screen.getByText("Add dark mode")).toBeInTheDocument();
    expect(screen.getByTestId("mock-roadmap-timeline")).toHaveAttribute("data-focused-epic", "");
    expect(screen.getByTestId("mock-roadmap-timeline")).toHaveAttribute("data-focused-story", "");
    expect(screen.getByTestId("roadmap-graph-action")).toBeDisabled();
  });

  // --- Header ---

  it("the timeline is titled Roadmap like the other roadmap views", async () => {
    mockApi.get.mockResolvedValue(makeResponse());
    renderWithProviders(<RoadmapTimelinePage />);

    await waitFor(() => expect(screen.getByTestId("mock-roadmap-timeline")).toBeInTheDocument());
    const heading = screen.getByTestId("roadmap-timeline-heading");
    expect(heading.tagName).toBe("H1");
    expect(heading.textContent).toBe("Roadmap");
    expect(screen.queryByRole("link", { name: "Back to Roadmap" })).not.toBeInTheDocument();
    expect(screen.getByTestId("roadmap-view-list")).toHaveAttribute("href", "/roadmap");
  });

  // --- Detail panel (item-detail hover/click) ---

  it("renders no detail panel when nothing is focused", async () => {
    mockApi.get.mockResolvedValue(makeResponse());

    renderWithProviders(<RoadmapTimelinePage />);

    await waitFor(() => expect(screen.getByTestId("mock-roadmap-timeline")).toBeInTheDocument());
    expect(screen.queryByTestId("roadmap-timeline-detail-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("roadmap-timeline-panel-empty")).toBeInTheDocument();
  });

  it("the panel is open on load, listing what is blocked or stalled", async () => {
    serve(makeResponse({ readiness: "BLOCKED", storyStalled: true }));
    renderWithProviders(<RoadmapTimelinePage />);

    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-panel-empty")).toBeInTheDocument());
    expect(screen.getByTestId("roadmap-timeline-panel")).toHaveAttribute("data-open");
    const items = (id: string) =>
      within(screen.getByTestId(id)).getAllByTestId("roadmap-timeline-panel-empty-item").map((i) => i.getAttribute("data-item-id"));
    expect(items("roadmap-timeline-panel-blocked")).toEqual(["22222222-2222-4222-8222-111111111111"]);
    expect(items("roadmap-timeline-panel-stalled")).toEqual(["22222222-2222-4222-8222-111111111111"]);
    expect(screen.queryByTestId("roadmap-timeline-detail-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("mock-roadmap-timeline")).toHaveAttribute("data-inset", "358");
    expect(screen.getByRole("complementary", { name: "Item details" })).toBe(screen.getByTestId("roadmap-timeline-panel"));
  });

  it("choosing a listed Story focuses it in the URL and the panel", async () => {
    serve(makeResponse({ readiness: "BLOCKED" }));
    renderWithProviders(<RoadmapTimelinePage />);
    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-panel-empty-item")).toBeInTheDocument());

    await userEvent.setup().click(screen.getByTestId("roadmap-timeline-panel-empty-item"));

    await waitFor(() => expect(searchParamsSpy.latestSearch).toBe("epic=11111111-1111-4111-8111-111111111111&story=22222222-2222-4222-8222-111111111111"));
    expect(searchParamsSpy.calls[searchParamsSpy.calls.length - 1]?.options).toEqual({ replace: true });
    expect(screen.getByTestId("roadmap-timeline-detail-title")).toHaveTextContent("Dark theme toggle");
  });

  it("an Epic's panel lists its blocked Stories, and choosing one focuses it", async () => {
    serve(makeResponse({ readiness: "BLOCKED" }));
    renderWithProviders(<RoadmapTimelinePage />, { initialEntries: ["/roadmap/timeline?epic=11111111-1111-4111-8111-111111111111"] });
    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-detail-story-item")).toBeInTheDocument());

    await userEvent.setup().click(screen.getByTestId("roadmap-timeline-detail-story-item"));

    await waitFor(() => expect(searchParamsSpy.latestSearch).toBe("epic=11111111-1111-4111-8111-111111111111&story=22222222-2222-4222-8222-111111111111"));
    expect(screen.getByTestId("roadmap-timeline-detail-title")).toHaveTextContent("Dark theme toggle");
  });

  it("focusing a Story renders the detail panel with its title and parent Epic", async () => {
    mockApi.get.mockResolvedValue(makeResponse());

    renderWithProviders(<RoadmapTimelinePage />, { initialEntries: ["/roadmap/timeline?epic=11111111-1111-4111-8111-111111111111&story=22222222-2222-4222-8222-111111111111"] });

    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-detail-panel")).toBeInTheDocument());
    expect(screen.getByTestId("roadmap-timeline-detail-title")).toHaveTextContent("Dark theme toggle");
    expect(screen.getByTestId("roadmap-timeline-detail-parent")).toHaveTextContent("Add dark mode");
  });

  it("focusing only an Epic renders the detail panel without a parent line", async () => {
    mockApi.get.mockResolvedValue(makeResponse());

    renderWithProviders(<RoadmapTimelinePage />, { initialEntries: ["/roadmap/timeline?epic=11111111-1111-4111-8111-111111111111"] });

    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-detail-panel")).toBeInTheDocument());
    expect(screen.getByTestId("roadmap-timeline-detail-title")).toHaveTextContent("Add dark mode");
    expect(screen.queryByTestId("roadmap-timeline-detail-parent")).not.toBeInTheDocument();
  });

  it("closing the panel clears the focus search params via history replace", async () => {
    mockApi.get.mockResolvedValue(makeResponse());
    const user = userEvent.setup();

    renderWithProviders(<RoadmapTimelinePage />, { initialEntries: ["/roadmap/timeline?epic=11111111-1111-4111-8111-111111111111&story=22222222-2222-4222-8222-111111111111"] });
    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-detail-panel")).toBeInTheDocument());

    await user.click(screen.getByTestId("roadmap-timeline-detail-close"));

    await waitFor(() => expect(screen.queryByTestId("roadmap-timeline-detail-panel")).not.toBeInTheDocument());
    const lastCall = searchParamsSpy.calls[searchParamsSpy.calls.length - 1];
    expect(lastCall?.options).toEqual({ replace: true });
    expect(searchParamsSpy.latestSearch).toBe("");
    expect(screen.getByTestId("roadmap-timeline-panel")).not.toHaveAttribute("data-open");
    expect(screen.getByTestId("mock-roadmap-timeline")).toHaveAttribute("data-inset", "0");

    await user.click(screen.getByTestId("roadmap-timeline-panel-open-button"));
    expect(screen.getByTestId("roadmap-timeline-panel")).toHaveAttribute("data-open");
    expect(screen.getByTestId("roadmap-timeline-panel-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-timeline-panel-open-button")).not.toBeInTheDocument();
  });

  it("closing the panel with something focused hands the canvas the hidden panel and the cleared focus together", async () => {
    mockApi.get.mockResolvedValue(makeResponse());
    renderWithProviders(<RoadmapTimelinePage />, { initialEntries: ["/roadmap/timeline?epic=11111111-1111-4111-8111-111111111111&story=22222222-2222-4222-8222-111111111111"] });
    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-detail-panel")).toBeInTheDocument());

    searchParamsSpy.defer = true;
    timelineRenders.length = 0;
    fireEvent.click(screen.getByTestId("roadmap-timeline-detail-close"));
    await waitFor(() => expect(searchParamsSpy.latestSearch).toBe(""));

    // The canvas refits only when it sees the new inset with nothing focused, in one render.
    const firstHidden = timelineRenders.find((r) => r.inset === 0);
    expect(firstHidden?.focused).toBe("");
  });

  it("a pick while the panel is hidden hands the canvas the panel and the focus together", async () => {
    mockApi.get.mockResolvedValue(makeResponse());
    renderWithProviders(<RoadmapTimelinePage />);
    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-panel")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("roadmap-timeline-detail-close"));
    expect(screen.getByTestId("mock-roadmap-timeline")).toHaveAttribute("data-inset", "0");

    searchParamsSpy.defer = true;
    timelineRenders.length = 0;
    fireEvent.click(screen.getByTestId("mock-focus-story-22222222-2222-4222-8222-111111111111"));
    await waitFor(() => expect(searchParamsSpy.latestSearch).toBe("epic=11111111-1111-4111-8111-111111111111&story=22222222-2222-4222-8222-111111111111"));

    // Seen apart, the canvas would refit for the panel and then pan, two moves for one pick.
    const firstShown = timelineRenders.find((r) => r.inset === 358);
    expect(firstShown?.focused).toBe("22222222-2222-4222-8222-111111111111");
  });

  it("the panel's close control is named for the item details", async () => {
    mockApi.get.mockResolvedValue(makeResponse());
    renderWithProviders(<RoadmapTimelinePage />, { initialEntries: ["/roadmap/timeline?epic=11111111-1111-4111-8111-111111111111"] });

    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-detail-panel")).toBeInTheDocument());
    expect(screen.getByTestId("roadmap-timeline-detail-close")).toHaveAccessibleName("Close item details");
    expect(screen.getAllByTestId("roadmap-timeline-detail-close")).toHaveLength(1);
  });

  it("Escape clears the focus but keeps the panel open", async () => {
    mockApi.get.mockResolvedValue(makeResponse());
    const user = userEvent.setup();
    renderWithProviders(<RoadmapTimelinePage />, { initialEntries: ["/roadmap/timeline?epic=11111111-1111-4111-8111-111111111111&story=22222222-2222-4222-8222-111111111111"] });
    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-detail-panel")).toBeInTheDocument());

    screen.getByTestId("mock-focus-story-22222222-2222-4222-8222-111111111111").focus();
    await user.keyboard("{Escape}");

    await waitFor(() => expect(searchParamsSpy.latestSearch).toBe(""));
    expect(searchParamsSpy.calls[searchParamsSpy.calls.length - 1]?.options).toEqual({ replace: true });
    expect(screen.getByTestId("roadmap-timeline-panel-empty")).toBeInTheDocument();
    expect(screen.getByTestId("roadmap-timeline-panel")).toHaveAttribute("data-open");
  });

  it("Escape on the page after choosing from the list deselects", async () => {
    serve(makeResponse({ readiness: "BLOCKED" }));
    renderWithProviders(<RoadmapTimelinePage />);
    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-panel-empty-item")).toBeInTheDocument());
    await userEvent.setup().click(screen.getByTestId("roadmap-timeline-panel-empty-item"));
    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-detail-panel")).toBeInTheDocument());
    // The chosen row unmounted with the swap, so focus is on body, outside the work area.
    expect(document.activeElement).toBe(document.body);

    fireEvent.keyDown(document.body, { key: "Escape" });

    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-panel-empty")).toBeInTheDocument());
    expect(searchParamsSpy.latestSearch).toBe("");
    expect(screen.getByTestId("roadmap-timeline-panel")).toHaveAttribute("data-open");
  });

  it("(guard: an Escape another handler claimed) an Escape on body that something already handled keeps the focus", async () => {
    mockApi.get.mockResolvedValue(makeResponse());
    renderWithProviders(<RoadmapTimelinePage />, { initialEntries: ["/roadmap/timeline?epic=11111111-1111-4111-8111-111111111111"] });
    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-detail-panel")).toBeInTheDocument());
    const claim = (e: Event) => e.preventDefault();
    document.addEventListener("keydown", claim, true);
    try {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    } finally {
      document.removeEventListener("keydown", claim, true);
    }

    expect(screen.getByTestId("roadmap-timeline-detail-panel")).toBeInTheDocument();
  });

  it("a keyboard pick lands focus on the item's title", async () => {
    serve(makeResponse({ readiness: "BLOCKED" }));
    renderWithProviders(<RoadmapTimelinePage />);
    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-panel-empty-item")).toBeInTheDocument());

    fireEvent.keyDown(document, { key: "Enter" });
    fireEvent.click(screen.getByTestId("roadmap-timeline-panel-empty-item"));
    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-detail-title")).toHaveFocus());
    expect(screen.getByTestId("roadmap-timeline-detail-title")).toHaveTextContent("Dark theme toggle");

    fireEvent.keyDown(document, { key: "Enter" });
    fireEvent.click(screen.getByTestId("mock-focus-lane-11111111-1111-4111-8111-111111111111"));
    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-detail-title")).toHaveTextContent("Add dark mode"));
    expect(screen.getByTestId("roadmap-timeline-detail-title")).toHaveFocus();
  });

  it("(guard: a pointer pick never moves focus) a pointer pick leaves focus where it was", async () => {
    mockApi.get.mockResolvedValue(makeResponse());
    renderWithProviders(<RoadmapTimelinePage />);
    await waitFor(() => expect(screen.getByTestId("mock-focus-story-22222222-2222-4222-8222-111111111111")).toBeInTheDocument());

    await userEvent.setup().click(screen.getByTestId("mock-focus-story-22222222-2222-4222-8222-111111111111"));
    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-detail-title")).toBeInTheDocument());
    expect(screen.getByTestId("roadmap-timeline-detail-title")).not.toHaveFocus();
  });

  it("an Escape from inside the panel hands focus to its close control", async () => {
    mockApi.get.mockResolvedValue(makeResponse());
    const user = userEvent.setup();
    renderWithProviders(<RoadmapTimelinePage />, { initialEntries: ["/roadmap/timeline?epic=11111111-1111-4111-8111-111111111111&story=22222222-2222-4222-8222-111111111111"] });
    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-detail-panel")).toBeInTheDocument());

    screen.getByTestId("roadmap-timeline-detail-title").focus();
    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-panel-empty")).toBeInTheDocument());
    expect(screen.getByTestId("roadmap-timeline-detail-close")).toHaveFocus();
  });

  it("a keyboard close hands focus to the pill", async () => {
    mockApi.get.mockResolvedValue(makeResponse());
    renderWithProviders(<RoadmapTimelinePage />);
    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-panel")).toBeInTheDocument());

    fireEvent.keyDown(document, { key: "Tab" });
    fireEvent.click(screen.getByTestId("roadmap-timeline-detail-close"));

    expect(screen.getByTestId("roadmap-timeline-panel")).toHaveAttribute("data-instant");
    expect(screen.getByTestId("roadmap-timeline-panel-open-button")).toHaveFocus();
  });

  it("an unresolved focused id renders no panel, consistent with the no-focus case", async () => {
    mockApi.get.mockResolvedValue(makeResponse());

    renderWithProviders(<RoadmapTimelinePage />, {
      initialEntries: ["/roadmap/timeline?epic=does-not-exist&story=does-not-exist-either"],
    });

    await waitFor(() => expect(screen.getByTestId("mock-roadmap-timeline")).toBeInTheDocument());
    expect(screen.queryByTestId("roadmap-timeline-detail-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("roadmap-timeline-panel-empty")).toBeInTheDocument();
  });

  it("on a phone the sheet holds the detail panel and the canvas is compact", async () => {
    mockTier = "phone";
    serve(makeResponse({ readiness: "BLOCKED" }));

    renderWithProviders(<RoadmapTimelinePage />, { initialEntries: ["/roadmap/timeline?epic=11111111-1111-4111-8111-111111111111&story=22222222-2222-4222-8222-111111111111"] });

    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-mobile-detail-overlay")).toBeInTheDocument());
    expect(
      screen.getByTestId("roadmap-timeline-mobile-detail-overlay").querySelector('[data-testid="roadmap-timeline-detail-panel"]'),
    ).not.toBeNull();
    expect(screen.getByTestId("mock-roadmap-timeline")).toHaveAttribute("data-compact", "true");
    expect(screen.getByTestId("mock-roadmap-timeline")).toHaveAttribute("data-inset", "0");
    expect(screen.queryByTestId("roadmap-timeline-panel-empty")).not.toBeInTheDocument();
  });

  it("on a tablet the panel is the sheet", async () => {
    mockTier = "tablet";
    mockApi.get.mockResolvedValue(makeResponse());
    renderWithProviders(<RoadmapTimelinePage />);
    await waitFor(() => expect(screen.getByTestId("mock-roadmap-timeline")).toBeInTheDocument());

    expect(screen.queryByTestId("roadmap-timeline-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("mock-roadmap-timeline")).toHaveAttribute("data-compact", "false");
    await userEvent.setup().click(screen.getByTestId("mock-focus-story-22222222-2222-4222-8222-111111111111"));

    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-mobile-detail-overlay")).toBeInTheDocument());
    expect(
      screen.getByTestId("roadmap-timeline-mobile-detail-overlay").querySelector('[data-testid="roadmap-timeline-detail-panel"]'),
    ).not.toBeNull();
  });

  it("closing the sheet leaves the docked panel open for a wider window", async () => {
    mockTier = "tablet";
    mockApi.get.mockResolvedValue(makeResponse());
    const user = userEvent.setup();
    const { rerender } = renderWithProviders(<RoadmapTimelinePage />, {
      initialEntries: ["/roadmap/timeline?epic=11111111-1111-4111-8111-111111111111&story=22222222-2222-4222-8222-111111111111"],
    });
    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-mobile-detail-overlay")).toBeInTheDocument());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("roadmap-timeline-detail-panel")).not.toBeInTheDocument());

    mockTier = "desktop";
    rerender(<RoadmapTimelinePage />);
    expect(screen.getByTestId("roadmap-timeline-panel")).toHaveAttribute("data-open");
  });

  it("crossing the docked breakpoint re-fits without motion", async () => {
    mockApi.get.mockResolvedValue(makeResponse());
    const user = userEvent.setup();
    renderWithProviders(<RoadmapTimelinePage />);
    await waitFor(() => expect(screen.getByTestId("mock-roadmap-timeline")).toHaveAttribute("data-inset", "358"));

    // A focus change re-renders the page; the tier mock is read on that render.
    timelineRenders.length = 0;
    mockTier = "tablet";
    await user.click(screen.getByTestId("mock-focus-lane-11111111-1111-4111-8111-111111111111"));
    const toTablet = timelineRenders.filter((r) => r.inset === 0);
    expect(toTablet.length).toBeGreaterThan(0);
    expect(toTablet[0].animate).toBe(false);

    timelineRenders.length = 0;
    mockTier = "desktop";
    await user.click(screen.getByTestId("mock-focus-story-22222222-2222-4222-8222-111111111111"));
    const toDesktop = timelineRenders.filter((r) => r.inset === 358);
    expect(toDesktop.length).toBeGreaterThan(0);
    expect(toDesktop[0].animate).toBe(false);
  });

  it("(guard: a panel over an empty roadmap) zero Epics shows the empty copy and no panel", async () => {
    mockApi.get.mockResolvedValue({ epics: [] });
    renderWithProviders(<RoadmapTimelinePage />);

    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-empty")).toBeInTheDocument());
    expect(screen.queryByTestId("roadmap-timeline-panel")).not.toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-timeline-panel-open-button")).not.toBeInTheDocument();
  });

  it("loading then loaded keeps one mounted page", async () => {
    let resolve: (v: RoadmapTimelineResponse) => void = () => {};
    mockApi.get.mockReturnValue(new Promise<RoadmapTimelineResponse>((r) => (resolve = r)));
    renderWithProviders(<RoadmapTimelinePage />);
    const shell = document.querySelector('[data-slot="page-shell"]');
    expect(shell).toHaveAttribute("data-page-enter", "rise");
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();

    resolve(makeResponse());
    await waitFor(() => expect(screen.getByTestId("roadmap-timeline-heading")).toBeInTheDocument());
    expect(document.querySelector('[data-slot="page-shell"]')).toBe(shell);
  });

  it("the page rises: header, then the canvas", async () => {
    mockApi.get.mockResolvedValue(makeResponse());
    renderWithProviders(<RoadmapTimelinePage />);
    await waitFor(() => expect(screen.getByTestId("mock-roadmap-timeline")).toBeInTheDocument());

    const row = screen.getByTestId("roadmap-timeline-heading").closest<HTMLElement>('[data-slot="page-header-row"]')!;
    expect(row.style.getPropertyValue("--enter-i")).toBe("0");
    const work = screen.getByTestId("roadmap-timeline-panel").parentElement!;
    expect(work).toHaveClass("motion-enter");
    expect(work.style.getPropertyValue("--enter-i")).toBe("1");
    expect(work).toContainElement(screen.getByTestId("mock-roadmap-timeline"));
  });

  it("says the load failed, with Retry, and never the empty copy, when the query errors", async () => {
    mockApi.get.mockRejectedValue(new Error("boom"));

    renderWithProviders(<RoadmapTimelinePage />);

    await waitFor(() => expect(screen.getByText("Failed to load epics.")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-timeline-empty")).not.toBeInTheDocument();
  });
});
