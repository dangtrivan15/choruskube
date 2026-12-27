import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { screen, fireEvent, act, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import { THEME_COOKIE, getCookie, setCookie, type Theme } from "@/lib/theme";
import { themeStore } from "@/lib/themeStore";
import MarkdownViewer from "../MarkdownViewer";

// 3a. Mock uses mermaid.render (not mermaid.run) — matches the rewritten MermaidDiagram.
// Hoisted: MarkdownViewer calls mermaid.initialize while it is imported, before this file's body runs.
const { mermaidRenderMock, mermaidInitializeMock, mermaidParseMock } = vi.hoisted(() => ({
  mermaidRenderMock: vi.fn().mockResolvedValue({ svg: "<svg>mock</svg>" }),
  mermaidInitializeMock: vi.fn(),
  // false: the source itself does not parse, so a failed render is not retried untinted.
  mermaidParseMock: vi.fn().mockResolvedValue(false),
}));
vi.mock("mermaid", () => ({
  default: {
    initialize: (...args: unknown[]) => mermaidInitializeMock(...args),
    render: (...args: unknown[]) => mermaidRenderMock(...args),
    parse: (...args: unknown[]) => mermaidParseMock(...args),
  },
}));

const moduleLoadInitializeCalls = [...mermaidInitializeMock.mock.calls];

const FLOWCHART = "```mermaid\nflowchart LR\n  a --> b\n```";
const DIFF_FLOWCHART = "```mermaid\nflowchart LR\n  a e1@==> b\n  class e1 added\n  classDef added stroke-width:3px\n```";

function lastInitializeConfig(): Record<string, unknown> {
  const calls = mermaidInitializeMock.mock.calls;
  return calls[calls.length - 1][0] as Record<string, unknown>;
}

describe("MarkdownViewer", () => {
  it("renders null for empty content", () => {
    const { container } = renderWithProviders(<MarkdownViewer content="" />);
    expect(container.innerHTML).toBe("");
  });

  it("renders plain text content", () => {
    renderWithProviders(<MarkdownViewer content="Hello world" />);
    expect(screen.getByText("Hello world")).toBeInTheDocument();
  });

  it("renders bold markdown syntax", () => {
    renderWithProviders(<MarkdownViewer content="This is **bold** text" />);
    const strong = screen.getByText("bold");
    expect(strong.tagName).toBe("STRONG");
  });

  it("renders italic markdown syntax", () => {
    renderWithProviders(<MarkdownViewer content="This is *italic* text" />);
    const em = screen.getByText("italic");
    expect(em.tagName).toBe("EM");
  });

  it("renders a top-level heading one level below the page title", () => {
    renderWithProviders(<MarkdownViewer content="# Main Title" />);
    const heading = screen.getByText("Main Title");
    expect(heading.tagName).toBe("H2");
  });

  it("headingLevel={4} renders # as h4 and ### as h6", () => {
    renderWithProviders(<MarkdownViewer content={"# One\n\n## Two\n\n### Three\n\n#### Four"} headingLevel={4} />);
    expect(screen.getByText("One").tagName).toBe("H4");
    expect(screen.getByText("Two").tagName).toBe("H5");
    expect(screen.getByText("Three").tagName).toBe("H6");
    expect(screen.getByText("Four").tagName).toBe("H6");
  });

  it("headingLevel={3} shifts every level by one", () => {
    renderWithProviders(<MarkdownViewer content={"# One\n\n## Two"} headingLevel={3} />);
    expect(screen.getByText("One").tagName).toBe("H3");
    expect(screen.getByText("Two").tagName).toBe("H4");
  });

  it("renders unordered lists", () => {
    renderWithProviders(
      <MarkdownViewer content={"- item one\n- item two\n- item three"} />
    );
    expect(screen.getByText("item one")).toBeInTheDocument();
    expect(screen.getByText("item two")).toBeInTheDocument();
    expect(screen.getByText("item three")).toBeInTheDocument();
  });

  // 3j. External link test — preserved; https links open in new tab.
  it("renders external https links with target=_blank and rel", () => {
    renderWithProviders(
      <MarkdownViewer content="Visit [Example](https://example.com)" />
    );
    const link = screen.getByText("Example");
    expect(link.tagName).toBe("A");
    expect(link).toHaveAttribute("href", "https://example.com");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("renders absolute images as img tags", () => {
    renderWithProviders(
      <MarkdownViewer content="![Alt text](https://example.com/image.png)" />
    );
    const img = screen.getByRole("img");
    expect(img).toBeInTheDocument();
    expect(img).toHaveAttribute("src", "https://example.com/image.png");
    expect(img).toHaveAttribute("alt", "Alt text");
  });

  it("falls back to text link when image fails to load", () => {
    renderWithProviders(
      <MarkdownViewer content="![Alt text](https://example.com/image.png)" />
    );
    const img = screen.getByRole("img");
    fireEvent.error(img);

    // After error, should show a text link instead
    const link = screen.getByText("Alt text");
    expect(link.tagName).toBe("A");
    expect(link).toHaveAttribute("href", "https://example.com/image.png");
  });

  it("resolves relative image paths with artifactContext", () => {
    renderWithProviders(
      <MarkdownViewer
        content="![Screenshot](screenshot.png)"
        artifactContext={{ runId: "run-1", execId: "exec-1" }}
      />
    );
    const img = screen.getByRole("img");
    expect(img).toBeInTheDocument();
    expect(img.getAttribute("src")).toContain("/runs/run-1/node-executions/exec-1/artifacts/screenshot.png");
  });

  it("a relative image that climbs out of the artifacts root renders its alt text, not an image or a link", () => {
    renderWithProviders(
      <MarkdownViewer
        content="![diagram](../../../../git-repos/x)"
        artifactContext={{ runId: "run-1", execId: "exec-1" }}
      />
    );
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("diagram")).toBeInTheDocument();
  });

  it("a ./ image path resolves inside the artifacts root", () => {
    renderWithProviders(
      <MarkdownViewer
        content="![shot](./shot.png)"
        artifactContext={{ runId: "run-1", execId: "exec-1" }}
      />
    );
    expect(screen.getByRole("img").getAttribute("src")).toMatch(/\/artifacts\/shot\.png$/);
  });

  it("a leading-slash image path resolves inside the artifacts root", () => {
    renderWithProviders(
      <MarkdownViewer
        content="![x](/shot.png)"
        artifactContext={{ runId: "run-1", execId: "exec-1" }}
      />
    );
    expect(screen.getByRole("img").getAttribute("src")).toMatch(/\/artifacts\/shot\.png$/);
  });

  it("does not resolve absolute URLs even with artifactContext", () => {
    renderWithProviders(
      <MarkdownViewer
        content="![Photo](https://cdn.example.com/photo.jpg)"
        artifactContext={{ runId: "run-1", execId: "exec-1" }}
      />
    );
    const img = screen.getByRole("img");
    expect(img).toHaveAttribute("src", "https://cdn.example.com/photo.jpg");
  });

  it("renders relative images as text links without artifactContext", () => {
    renderWithProviders(
      <MarkdownViewer content="![Chart](chart.png)" />
    );
    // Without artifactContext, relative path stays as-is — still rendered as img
    const img = screen.getByRole("img");
    expect(img).toHaveAttribute("src", "chart.png");
  });

  it("renders inline code", () => {
    renderWithProviders(<MarkdownViewer content="Use `const x = 1`" />);
    const code = screen.getByText("const x = 1");
    expect(code.tagName).toBe("CODE");
  });

  it("renders GFM tables", () => {
    const tableContent =
      "| Name | Value |\n| --- | --- |\n| Alice | 42 |\n| Bob | 99 |";
    renderWithProviders(<MarkdownViewer content={tableContent} />);
    expect(screen.getByText("Name")).toBeInTheDocument();
    expect(screen.getByText("Alice")).toBeInTheDocument();
    expect(screen.getByText("99")).toBeInTheDocument();
  });

  it("renders GFM strikethrough", () => {
    renderWithProviders(<MarkdownViewer content="This is ~~deleted~~ text" />);
    const del = screen.getByText("deleted");
    expect(del.tagName).toBe("DEL");
  });

  it("shows Raw toggle button", () => {
    renderWithProviders(<MarkdownViewer content="# Hello" />);
    expect(screen.getByText("Raw")).toBeInTheDocument();
  });

  it("makes the Raw toggle the shared Button, without a private type size", () => {
    renderWithProviders(<MarkdownViewer content="# Hello" />);
    const toggle = screen.getByRole("button", { name: "Raw" });
    expect(toggle).toHaveAttribute("data-slot", "button");
    expect(toggle.className).not.toContain("text-[10px]");
  });

  it("toggles between Raw and Rendered views", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <MarkdownViewer content="**bold text**" />
    );

    // Initially rendered — bold text should be in a <strong>
    expect(screen.getByText("bold text").tagName).toBe("STRONG");

    // Click Raw button to show raw markdown
    await user.click(screen.getByText("Raw"));

    // Now the toggle button should say "Rendered"
    expect(screen.getByText("Rendered")).toBeInTheDocument();
    // The raw markdown source should be visible
    expect(screen.getByText("**bold text**")).toBeInTheDocument();

    // Click Rendered button to go back
    await user.click(screen.getByText("Rendered"));
    expect(screen.getByText("Raw")).toBeInTheDocument();
    expect(screen.getByText("bold text").tagName).toBe("STRONG");
  });

  it("applies custom maxHeight class", () => {
    const { container } = renderWithProviders(
      <MarkdownViewer content="Some content" maxHeight="max-h-96" />
    );
    const contentDiv = container.querySelector(".max-h-96");
    expect(contentDiv).toBeInTheDocument();
    expect(contentDiv).toHaveAttribute("data-slot", "card");
    expect(contentDiv?.className).not.toMatch(/\bborder\b/);
  });

  it("renders blockquotes", () => {
    renderWithProviders(<MarkdownViewer content="> This is a quote" />);
    const quote = screen.getByText("This is a quote");
    expect(quote.closest("blockquote")).toBeInTheDocument();
  });

  // 3b. Updated mermaid dispatch test — uses mermaidRenderMock (not mermaidRunMock).
  it("dispatches ```mermaid fenced blocks to mermaid.render instead of rendering as code", async () => {
    mermaidRenderMock.mockClear();
    const mermaidContent =
      "```mermaid\nsequenceDiagram\n  participant A\n  A->>B: hello\n```";
    renderWithProviders(<MarkdownViewer content={mermaidContent} />);

    const diagram = await screen.findByTestId("mermaid-diagram");
    expect(diagram).toBeInTheDocument();
    // mermaid CSS class removed — no toHaveClass("mermaid") assertion.

    // mermaid.render was called with an id string and the source string.
    expect(mermaidRenderMock).toHaveBeenCalled();
    const [callId, callSource] = mermaidRenderMock.mock.calls[0] as [string, string];
    expect(typeof callId).toBe("string");
    // Every sequenceDiagram participant alias is quoted unconditionally before
    // render — a no-op for a non-colliding alias like "A" other
    // than the added quotes themselves. "B" is never declared via a
    // `participant` line, but Mermaid implicitly creates it as a participant
    // the first time it's used as a message target, so it's collected and
    // quoted too.
    expect(callSource).toBe('sequenceDiagram\n  participant "A"\n  "A"->>"B": hello');

    // The diagram element should indicate successful render.
    await waitFor(() => expect(diagram).toHaveAttribute("data-rendered", "true"));
  });

  it("initializes mermaid with the base theme before each render", async () => {
    mermaidRenderMock.mockClear();
    mermaidInitializeMock.mockClear();
    renderWithProviders(<MarkdownViewer content={"```mermaid\nflowchart LR\n  a --> b\n```"} />);
    await waitFor(() => expect(mermaidRenderMock).toHaveBeenCalled());

    expect(mermaidInitializeMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        theme: "base",
        securityLevel: "strict",
        suppressErrorRendering: true,
        startOnLoad: false,
      }),
    );
    const initOrders = mermaidInitializeMock.mock.invocationCallOrder;
    const initOrder = initOrders[initOrders.length - 1];
    expect(initOrder).toBeLessThan(mermaidRenderMock.mock.invocationCallOrder[0]);
  });

  // Without it, mermaid's own window-load run() renders any .mermaid element with default settings.
  it("initializes mermaid once at import with startOnLoad off", () => {
    expect(moduleLoadInitializeCalls).toHaveLength(1);
    expect(moduleLoadInitializeCalls[0][0]).toMatchObject({ startOnLoad: false, securityLevel: "strict" });
  });

  describe("on a theme toggle", () => {
    let cookieBefore: string | null = null;
    let themeBefore: Theme = "light";

    beforeEach(() => {
      cookieBefore = getCookie(THEME_COOKIE);
      themeBefore = themeStore.getSnapshot();
    });

    afterEach(() => {
      if (themeStore.getSnapshot() !== themeBefore) act(() => themeStore.toggle());
      if (cookieBefore === null) document.cookie = `${THEME_COOKIE}=;path=/;max-age=0`;
      else setCookie(THEME_COOKIE, cookieBefore);
    });

    it("re-renders a diagram", async () => {
      mermaidRenderMock.mockClear();
      renderWithProviders(<MarkdownViewer content={FLOWCHART} />);
      await waitFor(() => expect(mermaidRenderMock).toHaveBeenCalledTimes(1));

      act(() => themeStore.toggle());

      await waitFor(() => expect(mermaidRenderMock).toHaveBeenCalledTimes(2));
    });

    it("tells mermaid whether the new theme is dark", async () => {
      mermaidRenderMock.mockClear();
      renderWithProviders(<MarkdownViewer content={FLOWCHART} />);
      await waitFor(() => expect(mermaidRenderMock).toHaveBeenCalledTimes(1));
      const startsDark = themeStore.getSnapshot() === "dark";
      expect(lastInitializeConfig().themeVariables).toMatchObject({ darkMode: startsDark });

      act(() => themeStore.toggle());

      await waitFor(() => expect(mermaidRenderMock).toHaveBeenCalledTimes(2));
      expect(lastInitializeConfig().themeVariables).toMatchObject({ darkMode: !startsDark });
    });

    it("keeps the drawn diagram until the new theme's render resolves", async () => {
      mermaidRenderMock.mockClear();
      mermaidRenderMock.mockResolvedValueOnce({ svg: "<svg>first</svg>" });
      renderWithProviders(<MarkdownViewer content={FLOWCHART} />);
      const diagram = await screen.findByTestId("mermaid-diagram");
      await waitFor(() => expect(diagram.innerHTML).toContain("first"));

      let resolveSecond!: (result: { svg: string }) => void;
      mermaidRenderMock.mockReturnValueOnce(
        new Promise<{ svg: string }>((resolve) => {
          resolveSecond = resolve;
        }),
      );
      act(() => themeStore.toggle());
      await waitFor(() => expect(mermaidRenderMock).toHaveBeenCalledTimes(2));

      expect(diagram.innerHTML).toContain("first");
      expect(diagram).toHaveAttribute("data-rendered", "true");
      // mermaid.render removes the element that already holds its id: the drawn diagram.
      const [firstId] = mermaidRenderMock.mock.calls[0] as [string, string];
      const [secondId] = mermaidRenderMock.mock.calls[1] as [string, string];
      expect(secondId).not.toBe(firstId);

      await act(async () => {
        resolveSecond({ svg: "<svg>second</svg>" });
      });
      expect(diagram.innerHTML).toContain("second");
    });

    it("reads the new theme's tokens for the re-render", async () => {
      // The app's tokens switch with the .dark class the store toggles before it notifies.
      const style = document.createElement("style");
      style.textContent =
        ":root { --status-success: #111111; --card: #aaaaaa; } " +
        ".dark { --status-success: #222222; --card: #bbbbbb; }";
      document.head.appendChild(style);
      try {
        const startsDark = themeStore.getSnapshot() === "dark";
        const [successBefore, successAfter] = startsDark ? ["#222222", "#111111"] : ["#111111", "#222222"];
        const cardAfter = startsDark ? "#aaaaaa" : "#bbbbbb";
        mermaidRenderMock.mockClear();
        renderWithProviders(<MarkdownViewer content={DIFF_FLOWCHART} />);
        await waitFor(() => expect(mermaidRenderMock).toHaveBeenCalledTimes(1));
        expect(mermaidRenderMock.mock.calls[0][1]).toContain(`classDef added stroke:${successBefore}`);

        act(() => themeStore.toggle());

        await waitFor(() => expect(mermaidRenderMock).toHaveBeenCalledTimes(2));
        const rerendered = mermaidRenderMock.mock.calls[1][1] as string;
        expect(rerendered).toContain(`classDef added stroke:${successAfter}`);
        expect(rerendered).not.toContain(successBefore);
        expect(lastInitializeConfig().themeVariables).toMatchObject({ primaryColor: cardAfter });
      } finally {
        style.remove();
      }
    });
  });

  describe("when the themed render fails", () => {
    it("retries once with the base config and draws the diagram untinted", async () => {
      mermaidRenderMock.mockClear();
      mermaidInitializeMock.mockClear();
      mermaidParseMock.mockResolvedValueOnce({ diagramType: "flowchart" });
      mermaidRenderMock.mockRejectedValueOnce(new Error("Unsupported color format"));
      mermaidRenderMock.mockResolvedValueOnce({ svg: "<svg>untinted</svg>" });
      renderWithProviders(<MarkdownViewer content={FLOWCHART} />);

      const diagram = await screen.findByTestId("mermaid-diagram");
      await waitFor(() => expect(diagram.innerHTML).toContain("untinted"));
      expect(screen.queryByText(/Mermaid render error/)).not.toBeInTheDocument();
      expect(mermaidRenderMock).toHaveBeenCalledTimes(2);
      const base = lastInitializeConfig();
      expect(base).toMatchObject({ startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true });
      expect(base).not.toHaveProperty("theme");
      expect(base).not.toHaveProperty("themeVariables");
      expect(base).not.toHaveProperty("themeCSS");
    });

    it("retries when the themed initialize itself throws", async () => {
      mermaidRenderMock.mockClear();
      mermaidParseMock.mockResolvedValueOnce({ diagramType: "flowchart" });
      mermaidInitializeMock.mockImplementationOnce(() => {
        throw new Error("Unsupported color format");
      });
      mermaidRenderMock.mockResolvedValueOnce({ svg: "<svg>untinted</svg>" });
      renderWithProviders(<MarkdownViewer content={FLOWCHART} />);

      const diagram = await screen.findByTestId("mermaid-diagram");
      await waitFor(() => expect(diagram.innerHTML).toContain("untinted"));
      expect(mermaidRenderMock).toHaveBeenCalledTimes(1);
    });

    // Like mermaid, the fakes below run each render and parse in turn and read the config when
    // their turn comes, not when they are called.
    it("keeps a diagram tinted that queues while another retries untinted", async () => {
      let live: Record<string, unknown> = {};
      let queue: Promise<unknown> = Promise.resolve();
      const enqueue = <T,>(job: () => T | Promise<T>): Promise<T> => {
        const run = queue.then(job);
        queue = run.catch(() => undefined);
        return run;
      };
      let releaseParse!: () => void;
      const parseHeld = new Promise<void>((resolve) => {
        releaseParse = resolve;
      });
      mermaidInitializeMock.mockImplementation((config: Record<string, unknown>) => {
        live = config;
      });
      mermaidParseMock.mockImplementationOnce(() =>
        enqueue(async () => {
          await parseHeld;
          return { diagramType: "flowchart" };
        }),
      );
      mermaidRenderMock.mockImplementation((_id: string, text: string) =>
        enqueue(() => {
          const themed = "theme" in live;
          if (themed && text.includes("Broken")) throw new Error("Unsupported color format");
          return { svg: `<svg>${themed ? "themed" : "plain"} ${text.split("\n")[1]}</svg>` };
        }),
      );
      try {
        renderWithProviders(<MarkdownViewer content={"```mermaid\nflowchart LR\n  Broken --> b\n```"} />);
        await waitFor(() => expect(mermaidParseMock).toHaveBeenCalled());
        renderWithProviders(<MarkdownViewer content={"```mermaid\nflowchart LR\n  Fine --> b\n```"} />);

        await act(async () => releaseParse());

        await waitFor(() => {
          const [broken, fine] = screen.getAllByTestId("mermaid-diagram");
          expect(broken.innerHTML).toContain("plain");
          expect(fine.innerHTML).toContain("Fine");
        });
        const [, fine] = screen.getAllByTestId("mermaid-diagram");
        expect(fine.innerHTML).toContain("themed");
      } finally {
        mermaidInitializeMock.mockImplementation(() => undefined);
        mermaidRenderMock.mockResolvedValue({ svg: "<svg>mock</svg>" });
      }
    });

    it("does not retry a source mermaid cannot parse", async () => {
      mermaidRenderMock.mockClear();
      mermaidInitializeMock.mockClear();
      mermaidRenderMock.mockRejectedValueOnce(new Error("Parse error on line 1"));
      renderWithProviders(<MarkdownViewer content={FLOWCHART} />);

      expect(await screen.findByText(/Mermaid render error: Parse error on line 1/)).toBeInTheDocument();
      expect(mermaidRenderMock).toHaveBeenCalledTimes(1);
      expect(mermaidInitializeMock).toHaveBeenCalledTimes(1);
    });
  });

  // 3c. Updated non-mermaid block test.
  it("renders non-mermaid fenced code blocks as <code> blocks unchanged", () => {
    mermaidRenderMock.mockClear();
    const jsContent = "```js\nconst x = 1;\n```";
    renderWithProviders(<MarkdownViewer content={jsContent} />);

    expect(screen.queryByTestId("mermaid-diagram")).not.toBeInTheDocument();
    // The js source still renders inside a <code> element.
    const code = screen.getByText(/const x = 1;/);
    expect(code.tagName).toBe("CODE");
    // mermaid.render must not be invoked for non-mermaid blocks.
    expect(mermaidRenderMock).not.toHaveBeenCalled();
  });

  // 3d. Updated render-failure test.
  it("falls back to raw source when mermaid render fails", async () => {
    mermaidRenderMock.mockClear();
    mermaidRenderMock.mockRejectedValueOnce(new Error("syntax error"));
    const badMermaid = "```mermaid\ninvalid syntax here\n```";
    renderWithProviders(<MarkdownViewer content={badMermaid} />);

    expect(await screen.findByText(/Mermaid render error/)).toBeInTheDocument();
    expect(screen.getByText(/syntax error/)).toBeInTheDocument();
    // Source is preserved so the artifact stays readable.
    expect(screen.getByText(/invalid syntax here/)).toBeInTheDocument();
  });

  // 3e. extractMermaidError behaviour — plain-object rejection.
  it("shows str field and raw source when mermaid rejects with a plain object", async () => {
    mermaidRenderMock.mockClear();
    const source = "graph TD\n  A --> B";
    mermaidRenderMock.mockRejectedValueOnce({ str: "unexpected token at line 2" });
    renderWithProviders(
      <MarkdownViewer content={"```mermaid\n" + source + "\n```"} />
    );

    // The .str field should appear in the error message.
    expect(
      await screen.findByText(/unexpected token at line 2/)
    ).toBeInTheDocument();
    // "[object Object]" must NOT appear — that was the old broken behaviour.
    expect(screen.queryByText(/\[object Object\]/)).not.toBeInTheDocument();
    // Raw source is preserved in the <pre> fallback block.
    // (Matches the existing error-path pattern — same as the "invalid syntax here" check above.)
    expect(screen.getByText(/graph TD/)).toBeInTheDocument();
  });

  // 3f. Per-diagram isolation — two mermaid blocks call mermaid.render independently.
  it("two mermaid diagrams call mermaid.render independently", async () => {
    mermaidRenderMock.mockClear();
    const content = [
      "```mermaid",
      "sequenceDiagram",
      "  participant Client",
      "```",
      "",
      "```mermaid",
      "sequenceDiagram",
      "  participant Worker",
      "```",
    ].join("\n");

    renderWithProviders(<MarkdownViewer content={content} />);

    // Wait for both diagrams to appear.
    await waitFor(() => {
      const diagrams = screen.getAllByTestId("mermaid-diagram");
      expect(diagrams).toHaveLength(2);
    });

    // mermaid.render was called exactly twice (once per diagram).
    expect(mermaidRenderMock).toHaveBeenCalledTimes(2);

    // Each call used a distinct id string.
    const [firstId] = mermaidRenderMock.mock.calls[0] as [string, string];
    const [secondId] = mermaidRenderMock.mock.calls[1] as [string, string];
    expect(firstId).not.toBe(secondId);
  });

  // 3g. 4-branch href classifier — https links open in new tab.
  it("routes https: links to new tab with target=_blank and rel", () => {
    renderWithProviders(
      <MarkdownViewer content="Click [here](https://external.example.com)" />
    );
    const link = screen.getByText("here");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  // 3g. 4-branch href classifier — root-relative paths use React Router Link.
  it("routes /path links to React Router Link without target=_blank", () => {
    renderWithProviders(
      <MarkdownViewer content="See [other doc](/docs/other)" />
    );
    const link = screen.getByText("other doc");
    // React Router <Link> renders as <a> without target attribute.
    expect(link).not.toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("href", "/docs/other");
  });

  // 3h. Cancellation — stale SVG is discarded when source changes mid-render.
  it("discards stale SVG when source changes before render resolves", async () => {
    mermaidRenderMock.mockClear();

    let resolveFirst!: (result: { svg: string }) => void;
    const firstPromise = new Promise<{ svg: string }>((resolve) => {
      resolveFirst = resolve;
    });
    let resolveSecond!: (result: { svg: string }) => void;
    const secondPromise = new Promise<{ svg: string }>((resolve) => {
      resolveSecond = resolve;
    });

    // Renders run one at a time, as in mermaid: the second starts once the first settles.
    mermaidRenderMock.mockReturnValueOnce(firstPromise);
    mermaidRenderMock.mockReturnValueOnce(secondPromise);

    const { rerender } = renderWithProviders(
      <MarkdownViewer content={"```mermaid\nsource1\n```"} />
    );
    await waitFor(() => expect(mermaidRenderMock).toHaveBeenCalledTimes(1));

    // Change source before the first render promise resolves.
    rerender(<MarkdownViewer content={"```mermaid\nsource2\n```"} />);

    // The stale first render settles while the second waits its turn — it must be discarded.
    const diagram = screen.getByTestId("mermaid-diagram");
    await act(async () => {
      resolveFirst({ svg: "<svg>stale</svg>" });
    });
    await waitFor(() => expect(mermaidRenderMock).toHaveBeenCalledTimes(2));
    expect(diagram.innerHTML).not.toContain("stale");
    expect(diagram).toHaveAttribute("data-rendered", "false");

    await act(async () => {
      resolveSecond({ svg: "<svg>second</svg>" });
    });
    expect(diagram.innerHTML).toContain("second");
  });

  it("skips a render that went stale while it waited its turn", async () => {
    mermaidRenderMock.mockClear();
    let resolveFirst!: (result: { svg: string }) => void;
    mermaidRenderMock.mockReturnValueOnce(
      new Promise<{ svg: string }>((resolve) => {
        resolveFirst = resolve;
      }),
    );
    const { rerender } = renderWithProviders(<MarkdownViewer content={"```mermaid\nsource1\n```"} />);
    await waitFor(() => expect(mermaidRenderMock).toHaveBeenCalledTimes(1));

    rerender(<MarkdownViewer content={"```mermaid\nsource2\n```"} />);
    rerender(<MarkdownViewer content={"```mermaid\nsource3\n```"} />);
    await act(async () => {
      resolveFirst({ svg: "<svg>stale</svg>" });
    });

    const diagram = screen.getByTestId("mermaid-diagram");
    await waitFor(() => expect(diagram).toHaveAttribute("data-rendered", "true"));
    expect(mermaidRenderMock).toHaveBeenCalledTimes(2);
    expect(mermaidRenderMock.mock.calls[1][1]).toContain("source3");
  });

  // End-to-end: a `;` mid-message-label is escaped to `#59;` before mermaid.render
  // is called, working around Mermaid's grammar treating `;` as a statement separator.
  it("escapes `;` to `#59;` in mermaid source labels before calling mermaid.render", async () => {
    mermaidRenderMock.mockClear();
    const content =
      "```mermaid\nsequenceDiagram\n  A->>B: Page fills available width; no card border\n```";
    renderWithProviders(<MarkdownViewer content={content} />);

    await screen.findByTestId("mermaid-diagram");
    expect(mermaidRenderMock).toHaveBeenCalled();
    const [, callSource] = mermaidRenderMock.mock.calls[0] as [string, string];
    expect(callSource).toContain("Page fills available width#59; no card border");
    // The raw `;` mid-label must not survive into mermaid's input.
    expect(callSource).not.toMatch(/width; no/);
  });

  // End-to-end: a sequenceDiagram participant alias that collides with a Mermaid
  // reserved word (`actor`) is quoted before mermaid.render is called, working
  // around Mermaid's grammar treating bare reserved words as keywords.
  it("quotes a reserved-word participant alias before calling mermaid.render", async () => {
    mermaidRenderMock.mockClear();
    const fenceSource =
      "sequenceDiagram\n  participant Actor as Any user/agent\n  Actor->>API: hello";
    const content = "```mermaid\n" + fenceSource + "\n```";
    renderWithProviders(<MarkdownViewer content={content} />);

    await screen.findByTestId("mermaid-diagram");
    expect(mermaidRenderMock).toHaveBeenCalled();
    const [, callSource] = mermaidRenderMock.mock.calls[0] as [string, string];

    // The healed source reaching mermaid.render has the alias quoted at both
    // the declaration and the message-arrow reference. "API" is never
    // declared via a `participant` line, but Mermaid implicitly creates it
    // as a participant the first time it's used as a message target, so it's
    // collected and quoted too (this quoting is unconditional).
    expect(callSource).toContain('participant "Actor" as Any user/agent');
    expect(callSource).toContain('"Actor"->>"API": hello');

    // The original, unquoted fence text is untouched — the Raw toggle still
    // shows exactly what was authored.
    expect(screen.getByText("Raw")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByText("Raw"));
    const pre = screen.getByText(/participant Actor as Any user\/agent/);
    expect(pre.textContent).toContain(fenceSource);
  });

  // 3i. Prose variant — now has Raw/Rendered toggle.
  it("prose variant still renders Raw/Rendered toggle", () => {
    renderWithProviders(<MarkdownViewer content="**bold**" variant="prose" />);
    expect(screen.getByText("Raw")).toBeInTheDocument();
  });

  // 3i. Prose variant — maxHeight class is not applied.
  it("prose variant does not apply maxHeight class to a wrapper", () => {
    const { container } = renderWithProviders(
      <MarkdownViewer content="text" variant="prose" maxHeight="max-h-96" />
    );
    expect(container.querySelector(".max-h-96")).not.toBeInTheDocument();
  });

  // 3g. 4-branch href classifier — protocol-relative URLs open in new tab (not routed as SPA paths).
  it("routes protocol-relative // links to new tab, not React Router", () => {
    renderWithProviders(
      <MarkdownViewer content="See [CDN](//cdn.example.com/asset.js)" />
    );
    const link = screen.getByText("CDN");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveAttribute("href", "//cdn.example.com/asset.js");
  });

  it("renders internal /path links as React Router Link with no target", () => {
    renderWithProviders(<MarkdownViewer content="Go to [Runs](/runs)" />);
    const link = screen.getByText("Runs");
    expect(link).toHaveAttribute("href", "/runs");
    expect(link).not.toHaveAttribute("target");
  });

  it("renders anchor #id links as plain <a> with no target", () => {
    renderWithProviders(<MarkdownViewer content="[Jump](#section)" />);
    const link = screen.getByText("Jump");
    expect(link.tagName).toBe("A");
    expect(link).toHaveAttribute("href", "#section");
    expect(link).not.toHaveAttribute("target");
  });

  it("renders mailto: links as plain <a> with no target", () => {
    renderWithProviders(<MarkdownViewer content="[Email](mailto:admin@example.com)" />);
    const link = screen.getByText("Email");
    expect(link.tagName).toBe("A");
    expect(link).toHaveAttribute("href", "mailto:admin@example.com");
    expect(link).not.toHaveAttribute("target");
  });

  it("javascript: hrefs are sanitised by react-markdown (regression)", () => {
    renderWithProviders(<MarkdownViewer content="[Bad](javascript:alert(1))" />);
    const link = screen.getByText("Bad");
    // react-markdown sanitizes javascript: URLs — href should be absent or not contain "javascript:"
    const href = link.getAttribute("href");
    expect(href === null || !href.includes("javascript:")).toBe(true);
  });

  it("renders prose variant without card border classes", () => {
    const { container } = renderWithProviders(
      <MarkdownViewer content="Hello" variant="prose" />
    );
    // The Raw toggle is a Button and carries its own transparent border.
    expect(container.querySelector(".border:not([data-slot='button'])")).not.toBeInTheDocument();
    expect(container.querySelector(".bg-muted\\/30")).not.toBeInTheDocument();
    expect(container.querySelector(".overflow-auto")).not.toBeInTheDocument();
  });

  it("renders card variant (default) as a Card well", () => {
    const { container } = renderWithProviders(
      <MarkdownViewer content="Hello" />
    );
    expect(container.querySelector('[data-slot="card"]')).toBeInTheDocument();
  });

  it("prose variant renders mermaid diagrams", async () => {
    mermaidRenderMock.mockClear();
    const mermaidContent = "```mermaid\nsequenceDiagram\n  participant A\n  A->>B: hello\n```";
    renderWithProviders(<MarkdownViewer content={mermaidContent} variant="prose" />);

    const diagram = await screen.findByTestId("mermaid-diagram");
    expect(diagram).toBeInTheDocument();
    await waitFor(() => expect(diagram).toHaveAttribute("data-rendered", "true"));
  });

  // HTML comment stripping
  it("strips HTML comments from rendered view, leaving surrounding content intact", () => {
    const { container } = renderWithProviders(
      <MarkdownViewer content={"<!-- DO NOT edit this heading -->\n\nHello world."} />
    );
    // The comment text must not appear in the rendered output.
    expect(screen.queryByText(/DO NOT edit this heading/)).not.toBeInTheDocument();
    // Surrounding content is preserved — use container.textContent to avoid
    // normalisation quirks when react-markdown includes leading whitespace in
    // the paragraph's text node.
    expect(container.textContent).toContain("Hello world.");
  });

  it("raw view shows original content including HTML comments", async () => {
    const user = userEvent.setup();
    const rawContent = "<!-- this is a comment -->\n\nSome text.";
    const { container } = renderWithProviders(<MarkdownViewer content={rawContent} />);

    // Switch to raw view.
    await user.click(screen.getByText("Raw"));

    // The raw view should show the original, unprocessed content including the
    // HTML comment text. We check the <pre> element directly because Testing
    // Library's getByText normaliser can struggle with exact-match of strings
    // that mix HTML-comment-like syntax with real newlines.
    const pre = container.querySelector("pre");
    expect(pre).toBeInTheDocument();
    expect(pre?.textContent).toContain("<!-- this is a comment -->");
    expect(pre?.textContent).toContain("Some text.");
  });

  it("strips HTML comment syntax inside fenced code blocks in rendered view (pre-processor limitation)", () => {
    // stripHtmlComments operates on the raw string before react-markdown parses it,
    // so HTML comment syntax inside fenced code blocks is also stripped.
    const content = "```\n<!-- comment inside code -->\nsome code\n```";
    renderWithProviders(<MarkdownViewer content={content} />);
    // "some code" is still present.
    expect(screen.getByText(/some code/)).toBeInTheDocument();
    // The comment text is stripped even though it was inside a code fence.
    expect(screen.queryByText(/comment inside code/)).not.toBeInTheDocument();
  });

  // Prose variant heading sizes follow the rendered level, all under the page title
  it("prose headings are sized by their rendered level, under the page title", () => {
    const { container } = renderWithProviders(
      <MarkdownViewer content={"# One\n\n## Two\n\n### Three\n\n#### Four\n\n##### Five\n\n###### Six"} variant="prose" />
    );
    const size = (tag: string) => container.querySelector(tag);
    expect(size("h2")).toHaveClass("text-base", "font-bold");
    expect(size("h3")).toHaveClass("text-sm", "font-semibold");
    expect(size("h4")).toHaveClass("text-[13px]", "font-semibold");
    expect(size("h5")).toHaveClass("text-[13px]", "font-semibold");
    const h6s = container.querySelectorAll("h6");
    expect(h6s).toHaveLength(2);
    for (const h6 of h6s) expect(h6).toHaveClass("text-[13px]", "font-semibold");
    for (const tag of ["h2", "h3", "h4", "h5", "h6"]) {
      for (const cls of ["text-2xl", "text-xl", "text-lg"]) expect(size(tag)).not.toHaveClass(cls);
    }
  });

  it("a prose doc's shallowest heading renders at the given level", () => {
    const { container } = renderWithProviders(
      <MarkdownViewer content={"## A\n\n### B"} variant="prose" topHeadingLevel={2} />
    );
    expect(screen.getByRole("heading", { level: 2, name: "A" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "B" })).toBeInTheDocument();
    expect(container.querySelector("h4")).toBeNull();
  });

  it("the shallowest heading follows the given level, however deep the content starts", () => {
    renderWithProviders(
      <MarkdownViewer content={"### A\n\n#### B"} variant="prose" topHeadingLevel={3} />
    );
    expect(screen.getByRole("heading", { level: 3, name: "A" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 4, name: "B" })).toBeInTheDocument();
  });

  it("a # line inside a fenced code block doesn't move the levels", () => {
    renderWithProviders(
      <MarkdownViewer content={"```\n# not a heading\n```\n\n## A\n\n### B"} variant="prose" topHeadingLevel={2} />
    );
    expect(screen.getByRole("heading", { level: 2, name: "A" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "B" })).toBeInTheDocument();
  });

  it("card variant ## renders an h3 with text-sm class (compact)", () => {
    const { container } = renderWithProviders(
      <MarkdownViewer content="## Section Heading" />
    );
    const h3 = container.querySelector("h3");
    expect(h3).toBeInTheDocument();
    expect(h3).toHaveClass("text-sm");
    expect(h3).not.toHaveClass("text-2xl");
  });

  it("card variant ### renders an h4 with text-sm class (compact)", () => {
    const { container } = renderWithProviders(
      <MarkdownViewer content="### Sub Heading" />
    );
    const h4 = container.querySelector("h4");
    expect(h4).toBeInTheDocument();
    expect(h4).toHaveClass("text-sm");
    expect(h4).not.toHaveClass("text-xl");
  });

  it("card variant #### renders an h5 with text-xs class (compact)", () => {
    const { container } = renderWithProviders(
      <MarkdownViewer content="#### Detail Heading" />
    );
    const h5 = container.querySelector("h5");
    expect(h5).toBeInTheDocument();
    expect(h5).toHaveClass("text-xs");
    expect(h5).not.toHaveClass("text-lg");
  });

  it("##### and ###### both render h6", () => {
    const { container } = renderWithProviders(
      <MarkdownViewer content={"##### Five\n\n###### Six"} />
    );
    expect(container.querySelectorAll("h6")).toHaveLength(2);
    expect(container.querySelector("h5")).toBeNull();
  });

  it("each variant's headings keep their weight (guard: a size refactor must not drop it)", () => {
    const prose = within(
      renderWithProviders(<MarkdownViewer content={"# One\n\n## Two\n\n#### Four"} variant="prose" />).container
    );
    expect(prose.getByRole("heading", { level: 2, name: "One" })).toHaveClass("font-bold");
    // Prose weight follows the rendered level, so the h3 a `##` renders is semibold, not bold.
    expect(prose.getByRole("heading", { level: 3, name: "Two" })).toHaveClass("font-semibold");
    expect(prose.getByRole("heading", { level: 3, name: "Two" })).not.toHaveClass("font-bold");
    expect(prose.getByRole("heading", { level: 5, name: "Four" })).toHaveClass("font-semibold");

    const card = within(renderWithProviders(<MarkdownViewer content={"## Two\n\n#### Four"} />).container);
    expect(card.getByRole("heading", { level: 3, name: "Two" })).toHaveClass("font-bold");
    expect(card.getByRole("heading", { level: 5, name: "Four" })).toHaveClass("font-semibold");

    const body = within(
      renderWithProviders(
        <MarkdownViewer content={"## Approach\n\n#### Notes"} variant="body" headingLevel={3} />
      ).container
    );
    expect(body.getByRole("heading", { level: 4, name: "Approach" })).toHaveClass("font-bold");
    expect(body.getByRole("heading", { level: 6, name: "Notes" })).toHaveClass("font-semibold");
  });

  // Prose variant list indentation
  it("prose variant ul has pl-6 class", () => {
    const { container } = renderWithProviders(
      <MarkdownViewer content={"- item one\n- item two"} variant="prose" />
    );
    const ul = container.querySelector("ul");
    expect(ul).toBeInTheDocument();
    expect(ul).toHaveClass("pl-6");
  });

  it("card variant ul has pl-4 class", () => {
    const { container } = renderWithProviders(
      <MarkdownViewer content={"- item one\n- item two"} />
    );
    const ul = container.querySelector("ul");
    expect(ul).toBeInTheDocument();
    expect(ul).toHaveClass("pl-4");
    expect(ul).not.toHaveClass("pl-6");
  });

  it("prose variant ol has pl-6 class", () => {
    const { container } = renderWithProviders(
      <MarkdownViewer content={"1. first\n2. second"} variant="prose" />
    );
    const ol = container.querySelector("ol");
    expect(ol).toBeInTheDocument();
    expect(ol).toHaveClass("pl-6");
  });

  it("card variant ol has pl-4 class", () => {
    const { container } = renderWithProviders(
      <MarkdownViewer content={"1. first\n2. second"} />
    );
    const ol = container.querySelector("ol");
    expect(ol).toBeInTheDocument();
    expect(ol).toHaveClass("pl-4");
    expect(ol).not.toHaveClass("pl-6");
  });

  describe("body variant", () => {
    it("the body variant reads as page text: no well and no height cap", () => {
      const { container } = renderWithProviders(
        <MarkdownViewer content="Some page text" variant="body" maxHeight="max-h-72" />
      );
      expect(container.querySelector('[data-slot="card"]')).toBeNull();
      expect(container.querySelector(".max-h-72")).toBeNull();
      expect(container.querySelector('[data-slot="markdown-body"]')).toHaveClass("text-sm");
    });

    it("its Raw toggle floats beside the text", () => {
      renderWithProviders(<MarkdownViewer content="Some page text" variant="body" />);
      const toggle = screen.getByRole("button", { name: "Raw" });
      expect(toggle).toHaveClass("float-right");
      expect(toggle).not.toHaveClass("absolute");
    });

    it("its raw view is preformatted page text, not a well", async () => {
      const user = userEvent.setup();
      const { container } = renderWithProviders(<MarkdownViewer content="**bold**" variant="body" />);
      await user.click(screen.getByRole("button", { name: "Raw" }));
      const pre = container.querySelector("pre")!;
      expect(pre).toHaveTextContent("**bold**");
      expect(pre).toHaveClass("whitespace-pre-wrap", "font-mono", "text-xs");
      expect(container.querySelector('[data-slot="card"]')).toBeNull();
    });

    it("a heading that opens the body text keeps no top margin beside the floated toggle", () => {
      renderWithProviders(<MarkdownViewer content={"# Plan\n\nText"} variant="body" headingLevel={3} />);
      const heading = screen.getByRole("heading", { level: 3, name: "Plan" });
      expect(heading).toHaveClass("first:mt-0");
      expect(heading.parentElement!.firstElementChild).toBe(heading);
    });

    it("a # at headingLevel 3 in the body variant is an h3 at section scale", () => {
      renderWithProviders(<MarkdownViewer content="# Plan" variant="body" headingLevel={3} />);
      expect(screen.getByRole("heading", { level: 3, name: "Plan" })).toHaveClass("text-base");
    });

    it("a ## in the body variant is at section scale, not the compact well's", () => {
      renderWithProviders(<MarkdownViewer content="## Approach" variant="body" headingLevel={3} />);
      const heading = screen.getByRole("heading", { level: 4, name: "Approach" });
      expect(heading).toHaveClass("text-base");
      expect(heading).not.toHaveClass("text-sm");
    });

    it("a #### in the body variant is body-sized, not the compact well's", () => {
      renderWithProviders(<MarkdownViewer content="#### Notes" variant="body" headingLevel={3} />);
      const heading = screen.getByRole("heading", { level: 6, name: "Notes" });
      expect(heading).toHaveClass("text-sm");
      expect(heading).not.toHaveClass("text-xs");
    });

    it("its lists and alerts read as page text", () => {
      const { container } = renderWithProviders(
        <MarkdownViewer content={"- one\n- two\n\n1. first\n\n> [!NOTE]\n> Alert body"} variant="body" />
      );
      expect(container.querySelector("ul")).toHaveClass("pl-6");
      expect(container.querySelector("ol")).toHaveClass("pl-6");
      expect(screen.getByTestId("markdown-alert")).not.toHaveClass("p-2");
    });
  });

  // linkBase bare-slug resolution
  it("linkBase: bare slug resolves to linkBase/slug via React Router Link", () => {
    renderWithProviders(
      <MarkdownViewer
        content="See [Workflow Templates](workflow-templates)"
        linkBase="/docs"
      />
    );
    const link = screen.getByText("Workflow Templates");
    // Should be an in-app SPA link, not an external anchor.
    expect(link).toHaveAttribute("href", "/docs/workflow-templates");
    expect(link).not.toHaveAttribute("target", "_blank");
  });

  it("linkBase: mailto: link is NOT treated as a bare slug", () => {
    renderWithProviders(
      <MarkdownViewer
        content="[Contact](mailto:admin@example.com)"
        linkBase="/docs"
      />
    );
    const link = screen.getByText("Contact");
    // mailto: contains ":" so it must NOT be resolved via linkBase.
    expect(link).toHaveAttribute("href", "mailto:admin@example.com");
    expect(link).not.toHaveAttribute("href", "/docs/mailto:admin@example.com");
  });

  describe("GitHub alerts", () => {
    it.each([
      ["NOTE", "Note", "info"],
      ["TIP", "Tip", "success"],
      ["IMPORTANT", "Important", "emphasis"],
      ["WARNING", "Warning", "warning"],
      ["CAUTION", "Caution", "error"],
    ])("renders > [!%s] as a %s callout with the %s tone", (marker, title, tone) => {
      renderWithProviders(<MarkdownViewer content={`> [!${marker}]\n> Alert body`} />);
      const alert = screen.getByTestId("markdown-alert");
      expect(alert).toHaveAttribute("data-tone", tone);
      expect(alert).toHaveTextContent(title);
      expect(alert).toHaveTextContent("Alert body");
      expect(alert).not.toHaveTextContent(`[!${marker}]`);
      expect(alert.closest("blockquote")).toBeNull();
    });

    it("renders the body in normal ink, not the muted italic quote style", () => {
      renderWithProviders(<MarkdownViewer content={"> [!NOTE]\n> Alert body"} />);
      const alert = screen.getByTestId("markdown-alert");
      expect(alert.className).not.toMatch(/\bitalic\b/);
      expect(alert.className).not.toMatch(/\btext-muted-foreground\b/);
    });

    it("accepts a lowercase marker", () => {
      renderWithProviders(<MarkdownViewer content={"> [!warning]\n> Alert body"} />);
      expect(screen.getByTestId("markdown-alert")).toHaveAttribute("data-tone", "warning");
    });

    it("keeps every paragraph and inline format after a marker on its own paragraph", () => {
      renderWithProviders(
        <MarkdownViewer content={"> [!IMPORTANT]\n>\n> First **bold** part\n>\n> Second part"} />
      );
      const alert = screen.getByTestId("markdown-alert");
      expect(screen.getByText("bold").tagName).toBe("STRONG");
      expect(alert).toHaveTextContent("Second part");
      // Title + two body paragraphs: the marker's own paragraph must not survive as an empty <p>.
      expect(alert.querySelectorAll("p")).toHaveLength(3);
    });

    it("accepts a marker ended by a hard line break", () => {
      renderWithProviders(<MarkdownViewer content={"> [!TIP]  \n> Alert body"} />);
      const alert = screen.getByTestId("markdown-alert");
      expect(alert).toHaveTextContent("Alert body");
      expect(alert.querySelector("br")).toBeNull();
    });

    it("leaves a marker followed by text on the same line as a plain quote", () => {
      renderWithProviders(<MarkdownViewer content="> [!NOTE] same line" />);
      expect(screen.queryByTestId("markdown-alert")).toBeNull();
      expect(screen.getByText("[!NOTE] same line").closest("blockquote")).toBeInTheDocument();
    });

    it("leaves an unknown alert kind as a plain quote", () => {
      renderWithProviders(<MarkdownViewer content={"> [!DANGER]\n> body"} />);
      expect(screen.queryByTestId("markdown-alert")).toBeNull();
    });

    it("leaves an alert nested inside a list as a plain quote, as GitHub does", () => {
      renderWithProviders(<MarkdownViewer content={"- > [!NOTE]\n  > nested"} />);
      expect(screen.queryByTestId("markdown-alert")).toBeNull();
    });
  });

  describe("GFM task lists", () => {
    it("renders read-only checkboxes without leaking the node prop", () => {
      renderWithProviders(<MarkdownViewer content={"- [x] done\n- [ ] todo"} />);
      const boxes = screen.getAllByRole("checkbox");
      expect(boxes).toHaveLength(2);
      expect(boxes[0]).toBeChecked();
      expect(boxes[1]).not.toBeChecked();
      boxes.forEach((box) => expect(box).not.toHaveAttribute("node"));
    });
  });
});
