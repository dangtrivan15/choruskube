import { memo, useEffect, useId, useRef, useState, useMemo, type ComponentPropsWithoutRef } from "react";
import { Link } from "react-router";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import mermaid, { type MermaidConfig, type RenderResult } from "mermaid";
import { AlertTriangle, Info, Lightbulb, MessageSquareWarning, OctagonAlert, type LucideIcon } from "lucide-react";
import StatusCallout from "@/components/ui/StatusCallout";
import { artifactUrl } from "@/lib/api";
import { isAlertKind, remarkAlerts, type AlertKind } from "@/lib/markdownAlerts";
import { remarkShallowestFirst } from "@/lib/markdownHeadings";
import { escapeMermaidSemicolons, quoteSequenceParticipantAliases } from "@/lib/mermaid";
import { mermaidThemeConfig, readMermaidThemeTokens, withDiffStrokes } from "@/lib/mermaidTheme";
import { useTheme } from "@/hooks/useTheme";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { CalloutTone } from "@/lib/statusColors";

const BASE_MERMAID_CONFIG = {
  startOnLoad: false,
  securityLevel: "strict",
  // Mermaid's default behavior on parse failure is to inject a "bomb" error SVG into a
  // body-level container as a side effect of render(), bypassing our contained error
  // box. suppressErrorRendering tells mermaid to reject the promise only, no DOM side
  // effects — see web-ui/node_modules/mermaid/dist/mermaid.esm.mjs:1485,1504.
  suppressErrorRendering: true,
} as const;

// Mermaid's window-load run() renders with whatever config it holds then; without this call
// that is its defaults, startOnLoad included.
mermaid.initialize(BASE_MERMAID_CONFIG);

// mermaid.render reads the global config when its turn in mermaid's own queue comes, not when it
// is called, so a retry's untinted config would reach a render another diagram queued meanwhile.
let renderTail: Promise<unknown> = Promise.resolve();
function renderAlone<T>(job: () => Promise<T>): Promise<T> {
  const run = renderTail.then(job);
  renderTail = run.catch(() => undefined);
  return run;
}

const REMARK_PLUGINS = [remarkGfm, remarkAlerts];
const PROSE_TOP_PLUGINS = [...REMARK_PLUGINS, remarkShallowestFirst];

const ALERT_STYLES: Record<AlertKind, { title: string; tone: CalloutTone; icon: LucideIcon }> = {
  note: { title: "Note", tone: "info", icon: Info },
  tip: { title: "Tip", tone: "success", icon: Lightbulb },
  important: { title: "Important", tone: "emphasis", icon: MessageSquareWarning },
  warning: { title: "Warning", tone: "warning", icon: AlertTriangle },
  caution: { title: "Caution", tone: "error", icon: OctagonAlert },
};

interface ArtifactContext {
  runId: string;
  execId: string;
}

interface MarkdownViewerProps {
  /** The raw markdown (or plain text) string to render. */
  content: string;
  /**
   * Maximum height CSS class (e.g. "max-h-48", "max-h-72"). Defaults to "max-h-48".
   * @note Ignored when `variant="prose"` or `variant="body"` — neither has a height constraint.
   */
  maxHeight?: string;
  /** When provided, relative image paths are resolved as artifact URLs. */
  artifactContext?: ArtifactContext;
  /** Rendering mode. "card" shows the embedded viewer chrome (border, height cap, Raw/Rendered
   *  toggle). "prose" renders markdown directly without a border or height cap, but still
   *  includes a Raw/Rendered toggle, suitable for full-page doc views. "body" renders a detail
   *  page's text at body size, with no well or height cap and a Raw/Rendered toggle floated beside it. */
  variant?: "card" | "prose" | "body";
  /**
   * Base path for resolving bare-slug links (e.g. `linkBase="/docs"` resolves
   * `[Foo](bar)` → `/docs/bar` via React Router Link). Has no effect on links
   * that already contain a URI scheme (http:, mailto:, etc.) or a leading slash.
   */
  linkBase?: string;
  /**
   * The heading level a markdown `#` renders at (default 2); each deeper level shifts with it and
   * nothing passes `h6`. A viewer inside a titled section passes the level below that title.
   */
  headingLevel?: 2 | 3 | 4;
  /**
   * `variant="prose"` only: the level the content's shallowest heading renders at, however deep
   * the markdown starts; deeper headings follow. Takes the place of `headingLevel`.
   */
  topHeadingLevel?: 2 | 3;
}

/** Strips HTML comments (`<!-- ... -->`) from a markdown string.
 *  Applied to the rendered view only — the raw-view toggle still shows the original.
 *  NOTE: because this is a string-level pre-processor, it also strips HTML comment
 *  syntax that appears inside fenced code blocks. */
function stripHtmlComments(content: string): string {
  return content.replace(/<!--[\s\S]*?-->/g, "");
}

/** Renders an <img> with an onError fallback to a text link; with no src, only the alt text. */
function ImageWithFallback({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);

  if (!src) return <span>{alt || "Image"}</span>;

  if (failed) {
    return (
      <a
        href={src}
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary underline underline-offset-2 hover:decoration-2"
      >
        {alt || "Image"}
      </a>
    );
  }

  return (
    <img
      src={src}
      alt={alt || "Image"}
      className="my-2 max-h-96 max-w-full rounded border object-contain"
      onError={() => setFailed(true)}
    />
  );
}

function isAbsoluteUrl(url: string): boolean {
  return /^https?:\/\//i.test(url) || url.startsWith("data:");
}

/** Extracts a human-readable error string from mermaid's rejection payload.
 *  mermaid v11 rejects with structured plain objects ({ str, hash }) rather than
 *  Error instances, so a simple String(e) produces "[object Object]". */
function extractMermaidError(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (
    e !== null &&
    typeof e === "object" &&
    "str" in e &&
    typeof (e as { str: unknown }).str === "string"
  ) {
    return (e as { str: string }).str;
  }
  return JSON.stringify(e);
}

/** Render a mermaid source string into an inline SVG via mermaid.render, which
 *  returns an SVG string that is injected via dangerouslySetInnerHTML.
 *  This eliminates both the DOM-mutation / React reconciler conflict and the
 *  concurrent-call interference present in mermaid.run().
 *  On render failure, falls back to showing the raw source so the artifact
 *  remains readable. */
function MermaidDiagram({ source }: { source: string }) {
  const { theme } = useTheme();
  const reactId = useId();
  const renderId = `mermaid-${reactId.replace(/[^a-zA-Z0-9]/g, "")}`;
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const renders = useRef(0);
  const healedSource = useMemo(
    () => escapeMermaidSemicolons(quoteSequenceParticipantAliases(source)),
    [source]
  );

  // Only a new source clears the diagram: a theme switch keeps the old one on screen until
  // the new render resolves.
  useEffect(() => {
    setSvg(null);
  }, [healedSource]);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    // mermaid.render first removes whatever element holds its id, which is the diagram on screen.
    const id = `${renderId}-${++renders.current}`;
    const draw = (config: MermaidConfig, text: string): Promise<RenderResult> => {
      mermaid.initialize({ ...BASE_MERMAID_CONFIG, ...config });
      return mermaid.render(id, text);
    };
    renderAlone(async (): Promise<RenderResult | null> => {
      if (cancelled) return null;
      const tokens = readMermaidThemeTokens();
      try {
        return await draw(mermaidThemeConfig(tokens, theme === "dark"), withDiffStrokes(healedSource, tokens));
      } catch (themedError: unknown) {
        // Retry untinted only when the theme is to blame: a source that does not parse would
        // fail again.
        if (!(await mermaid.parse(healedSource, { suppressErrors: true }))) throw themedError;
        return draw({}, healedSource);
      }
    })
      .then((result) => {
        if (result && !cancelled) setSvg(result.svg);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(extractMermaidError(e));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [healedSource, renderId, theme]);

  if (error) {
    return (
      <div className="my-2 rounded border border-destructive/40 bg-destructive/5 p-2">
        <div className="mb-1 text-[10px] font-semibold text-destructive">
          Mermaid render error: {error}
        </div>
        <pre className="overflow-x-auto text-[11px] text-muted-foreground whitespace-pre">
          {source}
        </pre>
      </div>
    );
  }

  return (
    <div
      data-testid="mermaid-diagram"
      data-rendered={svg !== null ? "true" : "false"}
      className="my-2 overflow-x-auto rounded border bg-background p-2"
      dangerouslySetInnerHTML={{ __html: svg ?? "" }}
    />
  );
}

/** Raw / Rendered toggle button rendered in the top-right corner of the viewer. */
function RawToggleButton({
  showRaw,
  onToggle,
  className,
}: {
  showRaw: boolean;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <Button
      type="button"
      variant="secondary"
      size="xs"
      onClick={onToggle}
      className={cn("absolute top-2 right-2 z-10", className)}
    >
      {showRaw ? "Rendered" : "Raw"}
    </Button>
  );
}

/**
 * Inline markdown viewer that renders inside existing content blocks.
 *
 * - Uses react-markdown + remark-gfm for safe, XSS-free rendering.
 * - GitHub alerts (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`) render as tone callouts.
 * - Styles applied via Tailwind classes on component overrides (no @tailwindcss/typography).
 * - Includes a Raw / Rendered toggle button in the top-right corner (every mode).
 * - Images are rendered inline with graceful fallback on load errors.
 * - SVGs are rendered via <img> tags only (prevents embedded script execution).
 * - Internal links (e.g. /docs/slug) navigate via React Router pushState.
 * - External links (http/https) open in a new tab.
 * - "card" variant (default): embedded Card well, height cap, and toggle.
 * - "prose" variant: no border or height cap, but still includes the Raw/Rendered toggle.
 * - "body" variant: a detail page's text at body size; no well or height cap, the toggle floated.
 * - HTML comments are stripped from the rendered view (raw view still shows the original).
 * - `linkBase` resolves bare-slug links (e.g. "workflow-templates") to SPA routes.
 */
function MarkdownViewerInner({
  content,
  maxHeight = "max-h-48",
  artifactContext,
  variant,
  linkBase,
  headingLevel = 2,
  topHeadingLevel,
}: MarkdownViewerProps) {
  const [showRaw, setShowRaw] = useState(false);

  // Strip HTML comments for the rendered view; the raw toggle still shows the original.
  const strippedContent = useMemo(() => stripHtmlComments(content), [content]);

  // Depend on individual fields so a new object reference with the same
  // values does not invalidate the memoisation.
  const proseTop = variant === "prose" ? topHeadingLevel : undefined;
  const markdownComponents = useMemo(
    () => buildMarkdownComponents(artifactContext, variant, linkBase, proseTop ?? headingLevel),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [artifactContext?.runId, artifactContext?.execId, variant, linkBase, headingLevel, proseTop]
  );

  if (!content) {
    return null;
  }

  // Prose mode: no border or height cap, but still includes the Raw/Rendered toggle.
  if (variant === "prose") {
    return (
      <div className="relative">
        <RawToggleButton showRaw={showRaw} onToggle={() => setShowRaw((prev) => !prev)} />

        {showRaw ? (
          <pre className="whitespace-pre-wrap text-sm">{content}</pre>
        ) : (
          <div className="prose-content">
            <ReactMarkdown
              remarkPlugins={proseTop ? PROSE_TOP_PLUGINS : REMARK_PLUGINS}
              components={markdownComponents}
            >
              {strippedContent}
            </ReactMarkdown>
          </div>
        )}
      </div>
    );
  }

  // Page text, not a capped box, so a long description scrolls with the page; the toggle floats so
  // the text wraps around it, and the text keeps its own block so its first heading is a first child.
  if (variant === "body") {
    return (
      <div data-slot="markdown-body" className="flow-root text-sm">
        <RawToggleButton
          showRaw={showRaw}
          onToggle={() => setShowRaw((prev) => !prev)}
          className="static float-right mb-1 ml-3"
        />
        {showRaw ? (
          <pre className="whitespace-pre-wrap font-mono text-xs">{content}</pre>
        ) : (
          <div>
            <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={markdownComponents}>
              {strippedContent}
            </ReactMarkdown>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="relative">
      <RawToggleButton showRaw={showRaw} onToggle={() => setShowRaw((prev) => !prev)} />

      {showRaw ? (
        <Card
          render={<pre />}
          className={cn(maxHeight, "overflow-auto p-3 pr-16 text-xs whitespace-pre-wrap")}
        >
          {content}
        </Card>
      ) : (
        <Card className={cn(maxHeight, "overflow-auto p-3 pr-16 text-xs")}>
          <ReactMarkdown
            remarkPlugins={REMARK_PLUGINS}
            components={markdownComponents}
          >
            {strippedContent}
          </ReactMarkdown>
        </Card>
      )}
    </div>
  );
}

/** Build Tailwind-styled component overrides for react-markdown.
 *  Heading and list sizes are variant-aware: prose mode uses document-scale
 *  typography; card mode uses compact sizes that fit the small viewer chrome. */
function buildMarkdownComponents(
  artifactContext?: ArtifactContext,
  variant?: "card" | "prose" | "body",
  linkBase?: string,
  headingLevel: 2 | 3 | 4 = 2,
): ComponentPropsWithoutRef<typeof ReactMarkdown>["components"] {
  const isProse = variant === "prose";
  // Body sizes go by Markdown level: `#` and `##` at section scale, `####` at body size.
  const isBody = variant === "body";
  // Markdown `#` renders at `headingLevel`, each deeper one a level lower; nothing passes h6.
  const tag = (md: number) => `h${Math.min(6, headingLevel + md - 1)}` as "h2" | "h3" | "h4" | "h5" | "h6";

  // Prose sizes follow the rendered level and all sit under the 19px page title.
  const proseSize = (md: number) => {
    const level = Math.min(6, headingLevel + md - 1);
    if (level <= 2) return "text-base font-bold";
    return level === 3 ? "text-sm font-semibold" : "text-[13px] font-semibold";
  };

  return {
    h1: ({ children }) => {
      const Tag = tag(1);
      return <Tag className={`mb-2 mt-3 ${isProse ? proseSize(1) : "text-base font-bold"} first:mt-0`}>{children}</Tag>;
    },
    h2: ({ children }) => {
      const Tag = tag(2);
      return <Tag className={`mb-2 mt-3 ${isBody ? "text-base font-bold" : isProse ? proseSize(2) : "text-sm font-bold"} first:mt-0`}>{children}</Tag>;
    },
    h3: ({ children }) => {
      const Tag = tag(3);
      return <Tag className={`mb-1 mt-2 ${isProse ? proseSize(3) : "text-sm font-semibold"} first:mt-0`}>{children}</Tag>;
    },
    h4: ({ children }) => {
      const Tag = tag(4);
      return <Tag className={`mb-1 mt-2 ${isBody ? "text-sm font-semibold" : isProse ? proseSize(4) : "text-xs font-semibold"} first:mt-0`}>{children}</Tag>;
    },
    h5: ({ children }) => {
      const Tag = tag(5);
      return <Tag className={isProse ? proseSize(5) : undefined}>{children}</Tag>;
    },
    h6: ({ children }) => <h6 className={isProse ? proseSize(6) : undefined}>{children}</h6>,

    // Block elements
    p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
    blockquote: ({ node, children }) => {
      const kind = node?.properties?.dataAlert;
      if (isAlertKind(kind)) {
        const { title, tone, icon } = ALERT_STYLES[kind];
        return (
          <StatusCallout
            tone={tone}
            title={title}
            icon={icon}
            data-testid="markdown-alert"
            className={`mb-2 text-[length:inherit] last:mb-0 ${isBody ? "" : isProse ? "" : "p-2"}`}
          >
            {children}
          </StatusCallout>
        );
      }
      return (
        <blockquote className="mb-2 border-l-2 border-muted-foreground/30 pl-3 italic text-muted-foreground">
          {children}
        </blockquote>
      );
    },
    hr: () => <hr className="my-3 border-border" />,

    // Lists — prose uses wider indentation for visual hierarchy; card uses compact.
    ul: ({ children }) => (
      <ul className={`mb-2 list-disc ${isBody ? "pl-6 space-y-1" : isProse ? "pl-6 space-y-1" : "pl-4"} last:mb-0`}>{children}</ul>
    ),
    ol: ({ children }) => (
      <ol className={`mb-2 list-decimal ${isBody ? "pl-6 space-y-1" : isProse ? "pl-6 space-y-1" : "pl-4"} last:mb-0`}>{children}</ol>
    ),
    li: ({ children }) => <li className="mb-0.5">{children}</li>,

    // Code
    code: ({ children, className }) => {
      // Fenced code blocks get a language className from react-markdown
      const isBlock = className?.startsWith("language-");
      if (isBlock) {
        const lang = className?.replace(/^language-/, "");
        if (lang === "mermaid") {
          return <MermaidDiagram source={String(children).replace(/\n$/, "")} />;
        }
        return (
          <code className="block overflow-x-auto rounded bg-muted/50 p-2 text-xs whitespace-pre">
            {children}
          </code>
        );
      }
      return (
        <code className="rounded bg-muted/50 px-1 py-0.5 text-[0.85em]">
          {children}
        </code>
      );
    },
    // For mermaid blocks the <code> override returns a top-level <div>; render
    // <pre> transparently in that case so we don't end up with a <pre> wrapping
    // a block element.
    pre: ({ children }) => {
      const child = Array.isArray(children) ? children[0] : children;
      if (
        child &&
        typeof child === "object" &&
        "type" in child &&
        (child as { type: unknown }).type === MermaidDiagram
      ) {
        return <>{children}</>;
      }
      return <pre className="mb-2 last:mb-0">{children}</pre>;
    },

    // Tables (GFM)
    table: ({ children }) => (
      <div className="mb-2 overflow-x-auto last:mb-0">
        <table className="w-full border-collapse text-xs">{children}</table>
      </div>
    ),
    thead: ({ children }) => (
      <thead className="border-b border-border">{children}</thead>
    ),
    tbody: ({ children }) => <tbody>{children}</tbody>,
    tr: ({ children }) => (
      <tr className="border-b border-border/50">{children}</tr>
    ),
    th: ({ children }) => (
      <th className="px-2 py-1 text-left font-semibold">{children}</th>
    ),
    td: ({ children }) => <td className="px-2 py-1">{children}</td>,

    // Links — classified into branches by href prefix.
    //
    // Branch order:
    //   1. Root-relative (/path, not //) → React Router Link (same-tab SPA nav)
    //   2. Anchor (#id)                  → plain <a> (same-page scroll)
    //   3. External (http/https//)       → new tab
    //   4. Bare slug with linkBase       → React Router Link resolved to linkBase/slug
    //   5. Everything else (mailto: etc) → native <a> (no target override)
    a: ({ href, children }) => {
      const h = href ?? "";
      if (h.startsWith("/") && !h.startsWith("//")) {
        // Root-relative internal route — SPA navigation, same tab.
        // The !startsWith("//") guard prevents protocol-relative URLs (//cdn.example.com)
        // from being routed as SPA paths.
        return <Link to={h} className="text-primary underline underline-offset-2 hover:decoration-2">{children}</Link>;
      }
      if (h.startsWith("#")) {
        // Anchor — same-page scroll, no target
        return <a href={h} className="text-primary underline underline-offset-2 hover:decoration-2">{children}</a>;
      }
      if (h.startsWith("http://") || h.startsWith("https://") || h.startsWith("//")) {
        // HTTP/HTTPS/protocol-relative external site — open in new tab
        return <a href={h} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-2 hover:decoration-2">{children}</a>;
      }
      if (linkBase && !h.includes(":")) {
        // Bare slug (e.g. "workflow-templates") with a linkBase configured —
        // resolve to linkBase/slug via React Router so cross-doc links stay
        // in-app without a full page reload.
        return <Link to={`${linkBase}/${h}`} className="text-primary underline underline-offset-2 hover:decoration-2">{children}</Link>;
      }
      // Other schemes (mailto:, tel:, etc.) — native browser handling, no target override
      return <a href={h} className="text-primary underline underline-offset-2 hover:decoration-2">{children}</a>;
    },

    // Images → inline with fallback
    img: ({ src, alt }) => {
      let resolvedSrc = src ?? "";
      // Resolve relative paths to artifact URLs when context is provided
      if (resolvedSrc && !isAbsoluteUrl(resolvedSrc) && artifactContext) {
        resolvedSrc =
          artifactUrl(artifactContext.runId, artifactContext.execId, resolvedSrc) ?? "";
      }
      return <ImageWithFallback src={resolvedSrc} alt={alt ?? ""} />;
    },

    // Inline styling
    strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
    em: ({ children }) => <em className="italic">{children}</em>,
    del: ({ children }) => <del className="line-through">{children}</del>,

    // Task lists (GFM)
    input: ({ checked, type: _type, node: _node, ...props }) => (
      <Checkbox checked={checked} readOnly className="mr-1" {...props} />
    ),
  };
}

const MarkdownViewer = memo(MarkdownViewerInner);
MarkdownViewer.displayName = "MarkdownViewer";

export default MarkdownViewer;
