import type { BrowserContext, TestInfo } from "@playwright/test";

const MAX_LINES = 300;

/**
 * Buffers what the browser reported going wrong in `context` (console errors and warnings,
 * uncaught page errors, failed requests) and returns a function that attaches it, plus the URL
 * of every open page, to a test that did not end as expected. A passing test attaches nothing.
 */
export function recordBrowserErrors(
  context: BrowserContext,
): (testInfo: TestInfo) => Promise<void> {
  const started = Date.now();
  const lines: string[] = [];
  let dropped = 0;
  const push = (line: string) => {
    if (lines.length >= MAX_LINES) {
      dropped++;
      return;
    }
    lines.push(`+${((Date.now() - started) / 1000).toFixed(3)}s ${line}`);
  };

  context.on("console", (msg) => {
    if (msg.type() !== "error" && msg.type() !== "warning") return;
    const { url, lineNumber } = msg.location();
    push(`console.${msg.type()} ${msg.text()}${url ? ` (${url}:${lineNumber})` : ""}`);
  });
  context.on("weberror", (webError) => {
    const err = webError.error();
    push(`pageerror ${err.stack ?? err.message}`);
  });
  context.on("requestfailed", (req) => {
    push(`requestfailed ${req.method()} ${req.url()}: ${req.failure()?.errorText ?? "unknown"}`);
  });

  return async (testInfo) => {
    if (testInfo.status === testInfo.expectedStatus) return;
    const report = lines.length ? [...lines] : ["(the browser reported no errors)"];
    if (dropped) report.push(`(${dropped} more not kept)`);
    const pages = context.pages().map((p) => `page open at ${p.url()}`);
    await testInfo.attach("browser-errors", {
      body: [...report, ...pages].join("\n"),
      contentType: "text/plain",
    });
  };
}
