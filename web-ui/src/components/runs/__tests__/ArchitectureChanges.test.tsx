import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import type { ArchCanvasEvent, ArchCanvasProps } from "@archcanvas/react";
import { renderWithProviders } from "@/__tests__/test-utils";
import { themeStore } from "@/lib/themeStore";
import type { ResolvedArtifactGroup } from "@/lib/types";
import ArchitectureChanges from "../ArchitectureChanges";

const box = vi.hoisted(() => ({ props: null as ArchCanvasProps | null, mounts: 0 }));

vi.mock("@archcanvas/react", () => ({
  ArchCanvas: (props: ArchCanvasProps) => {
    box.props = props;
    useEffect(() => {
      box.mounts += 1;
    }, []);
    return <div data-testid="archcanvas-stub" />;
  },
}));

vi.mock("@/hooks/useArtifacts", () => ({
  useArtifacts: vi.fn(),
  useArtifactContent: vi.fn(),
}));

import { useArtifactContent, useArtifacts } from "@/hooks/useArtifacts";
const mockListing = useArtifacts as ReturnType<typeof vi.fn>;
const mockContent = useArtifactContent as ReturnType<typeof vi.fn>;

const planGroup: ResolvedArtifactGroup = {
  nodeExecutionId: "plan-exec",
  nodeLabel: "plan",
  artifacts: [
    { name: "plan.md", description: null, required: true },
    { name: "maps.json", description: null, required: false },
  ],
};

const repoMaps = (tag: string) => ({
  before: [{ path: "archcanvas/main.yaml", content: `before ${tag}\n` }],
  after: [{ path: "archcanvas/main.yaml", content: `after ${tag}\n` }],
  notes: [{ address: "main:cache", why: `① ${tag}` }],
});

function listed(names: string[]) {
  mockListing.mockReturnValue({
    data: names.map((name) => ({ name, size: 1, lastModified: "" })),
    isLoading: false,
    isError: false,
  });
}

function content(text: string | undefined, extra: Record<string, unknown> = {}) {
  mockContent.mockReturnValue({ data: text, isLoading: false, isError: false, ...extra });
}

function render(groups: ResolvedArtifactGroup[] | null = [planGroup]) {
  return renderWithProviders(<ArchitectureChanges runId="run-1" groups={groups} />);
}

describe("ArchitectureChanges", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    box.props = null;
    box.mounts = 0;
    listed(["plan.md", "maps.json"]);
    content(JSON.stringify({ repos: { core: repoMaps("core") } }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders nothing when no group declares maps.json", () => {
    const { container } = render([{ ...planGroup, artifacts: [planGroup.artifacts[0]] }]);

    expect(container).toBeEmptyDOMElement();
    expect(mockContent.mock.lastCall?.[2]).toBeNull();
  });

  it("renders nothing and fetches nothing when Plan wrote no maps.json", () => {
    listed(["plan.md"]);

    const { container } = render();

    expect(container).toBeEmptyDOMElement();
    expect(mockContent).toHaveBeenLastCalledWith("run-1", "plan-exec", null);
  });

  it("renders nothing for a gate with no artifact groups", () => {
    const { container } = render(null);

    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when maps.json names no repo", () => {
    content('{"repos": {}}');

    const { container } = render();

    expect(container).toBeEmptyDOMElement();
  });

  it("says why when maps.json cannot be read, and shows no box", () => {
    content('{"repos": {');

    render();

    expect(screen.getByText("Architecture changes")).toBeInTheDocument();
    expect(screen.getByTestId("architecture-changes-error")).toHaveTextContent("maps.json is not JSON.");
    expect(screen.queryByTestId("archcanvas-stub")).not.toBeInTheDocument();
  });

  it("says so when maps.json fails to load", () => {
    content(undefined, { isError: true });

    render();

    expect(screen.getByTestId("architecture-changes-error")).toHaveTextContent("Could not load maps.json.");
  });

  it("hands one repo's maps to a view-mode box, with no picker", () => {
    render();

    expect(mockContent).toHaveBeenLastCalledWith("run-1", "plan-exec", "maps.json");
    expect(screen.getByTestId("archcanvas-stub")).toBeInTheDocument();
    expect(box.props).toMatchObject({
      contractVersion: 1,
      mode: "view",
      files: repoMaps("core").after,
      baseline: repoMaps("core").before,
      changeNotes: repoMaps("core").notes,
    });
    expect(screen.queryByTestId("architecture-repo-picker")).not.toBeInTheDocument();
  });

  it("picks between repos and remounts the box with the picked repo's copies", async () => {
    content(JSON.stringify({ repos: { core: repoMaps("core"), web: repoMaps("web") } }));
    const user = userEvent.setup();

    render();
    expect(box.props?.files).toEqual(repoMaps("core").after);
    expect(box.mounts).toBe(1);

    await user.click(screen.getByTestId("architecture-repo-picker"));
    await user.click(screen.getByTestId("architecture-repo-option-web"));

    expect(box.props?.files).toEqual(repoMaps("web").after);
    expect(box.props?.baseline).toEqual(repoMaps("web").before);
    expect(box.props?.changeNotes).toEqual(repoMaps("web").notes);
    expect(box.mounts).toBe(2);
  });

  it("moves the one box into a large view and back, never showing two at once", async () => {
    const user = userEvent.setup();
    render();
    expect(screen.getAllByTestId("archcanvas-stub")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Expand architecture changes" }));

    const dialog = await screen.findByTestId("architecture-changes-dialog");
    expect(screen.getAllByTestId("archcanvas-stub")).toHaveLength(1);
    expect(dialog).toContainElement(screen.getByTestId("archcanvas-stub"));
    expect(screen.queryByTestId("architecture-changes-box")).not.toBeInTheDocument();

    await user.keyboard("{Escape}");

    expect(await screen.findByTestId("architecture-changes-box")).toContainElement(
      screen.getByTestId("archcanvas-stub"),
    );
    expect(screen.getAllByTestId("archcanvas-stub")).toHaveLength(1);
  });

  it("follows the host theme, re-reading its colours on each switch", () => {
    const root = document.documentElement.style;
    root.setProperty("--background", "#faf4ed");
    render();
    const before = box.props?.theme?.mode;
    expect(box.props?.theme?.palette?.background).toBe("#faf4ed");

    // The .dark class swaps the token values; set the new one before the switch notifies.
    root.setProperty("--background", "#191724");
    act(() => themeStore.toggle());

    expect(box.props?.theme?.mode).toBe(before === "dark" ? "light" : "dark");
    expect(box.props?.theme?.palette?.background).toBe("#191724");
    act(() => themeStore.toggle());
    root.removeProperty("--background");
  });

  it("opens only web links the box asks for, in a new tab without an opener", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    render();
    const send = (event: ArchCanvasEvent) => box.props?.onEvent?.(event);

    send({ type: "openExternal", url: "javascript:alert(1)" });
    send({ type: "openExternal", url: "data:text/html,hi" });
    send({ type: "openExternal", url: "/relative" });
    expect(open).not.toHaveBeenCalled();

    send({ type: "openExternal", url: "https://example.com/docs" });
    expect(open).toHaveBeenCalledWith("https://example.com/docs", "_blank", "noopener,noreferrer");
  });

  it("logs the box's errors instead of failing the gate", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    render();

    box.props?.onEvent?.({ type: "error", code: "load-failed", message: "bad map", fatal: true });

    expect(warn).toHaveBeenCalledWith("ArchCanvas load-failed: bad map");
  });
});
