import { test, expect } from "../fixtures";
import { resolveColor, toggleTheme } from "../helpers/colors";
import { openNavMenu, closeNavMenu } from "../helpers/nav";

test.describe("Documentation", () => {
  test("shows documentation index", async ({ docsPage }) => {
    await docsPage.goto();
    await expect(docsPage.heading).toBeVisible();
    await expect(docsPage.docListItems.first()).toBeVisible();
  });

  test("navigates to a doc page", async ({ docsPage }) => {
    await docsPage.goto();
    await docsPage.selectDoc("Getting Started");
    await expect(docsPage.pageTitle).toContainText("Getting Started");
    await expect(docsPage.pageContent).toBeVisible();
  });

  test("documentation link exists in the navigation menu", async ({ page }) => {
    await page.goto("/");
    await openNavMenu(page);
    await expect(page.getByTestId("nav-documentation")).toBeVisible();
    await closeNavMenu(page);
  });

  // 6a — Multiple mermaid diagrams render independently with no cross-contamination.
  test("renders multiple mermaid diagrams without cross-contamination", async ({ docsPage }) => {
    await docsPage.goto();
    await docsPage.selectDoc("Getting Started");

    // Wait for both diagrams to finish rendering.
    await expect(docsPage.mermaidDiagrams).toHaveCount(2);
    for (const diagram of await docsPage.mermaidDiagrams.all()) {
      await expect(diagram).toHaveAttribute("data-rendered", "true");
      await expect(diagram.locator("svg")).toBeVisible();
    }

    // Each SVG contains only its own participants.
    const first  = docsPage.mermaidDiagrams.nth(0);
    const second = docsPage.mermaidDiagrams.nth(1);
    await expect(first).toContainText("Client");
    await expect(first).not.toContainText("Worker");
    await expect(second).toContainText("Worker");
    await expect(second).not.toContainText("Client");
  });

  // Regression: a sequenceDiagram alias that is a Mermaid reserved word (`actor`) must render.
  // Features Overview has two diagrams; "Reviewer" picks Approval Flow, and a failed render
  // emits no mermaid-diagram node (only a raw-source box), so it can never match this filter.
  test("renders a sequence diagram whose participant alias is a reserved word", async ({
    docsPage,
  }) => {
    await docsPage.goto();
    await docsPage.selectDoc("Features Overview");

    const diagram = docsPage.mermaidDiagrams.filter({ hasText: "Reviewer" });
    await expect(diagram).toHaveCount(1);
    await expect(diagram).toHaveAttribute("data-rendered", "true");
    await expect(diagram.locator("svg")).toBeVisible();
    await expect(diagram).toContainText("Reviewer");
  });

  // A spec's diff classes (added / removed / changed) take their stroke from the active theme's
  // status tokens: node shapes via themeCSS, edge paths via an appended classDef.
  test("colors a spec diff diagram from the active theme", async ({ docsPage, page }) => {
    await docsPage.goto();
    await docsPage.selectDoc("Roadmap");

    const diagram = docsPage.mermaidDiagrams.filter({ hasText: "New queue" });
    await expect(diagram).toHaveAttribute("data-rendered", "true");

    const addedStroke = () =>
      diagram.locator("g.node.added rect, g.node.added polygon").first().evaluate(
        (el) => getComputedStyle(el).stroke,
      );
    const edgeStroke = (id: string) => () =>
      diagram.locator(`path[data-et="edge"][id$="${id}"]`).first().evaluate(
        (el) => getComputedStyle(el).stroke,
      );
    const addedEdgeStroke = edgeStroke("e1");
    const removedStroke = edgeStroke("e2");

    const successBefore = await resolveColor(page, "var(--status-success)");
    const errorBefore = await resolveColor(page, "var(--status-error)");
    await expect.poll(addedStroke).toBe(successBefore);
    await expect.poll(addedEdgeStroke).toBe(successBefore);
    await expect.poll(removedStroke).toBe(errorBefore);

    await toggleTheme(page);

    const successAfter = await resolveColor(page, "var(--status-success)");
    const errorAfter = await resolveColor(page, "var(--status-error)");
    expect(successAfter).not.toBe(successBefore);
    expect(errorAfter).not.toBe(errorBefore);
    await expect.poll(addedStroke).toBe(successAfter);
    await expect.poll(addedEdgeStroke).toBe(successAfter);
    await expect.poll(removedStroke).toBe(errorAfter);
  });

  // The "Best Practices" doc carries one `> [!WARNING]` alert, on merge-on-approval gates.
  test("renders a GitHub alert as a tone callout, not a quote", async ({ docsPage }) => {
    await docsPage.goto();
    await docsPage.selectDoc("Best Practices");

    await expect(docsPage.alerts).toHaveCount(1);
    const alert = docsPage.alerts.first();
    await expect(alert).toHaveAttribute("data-tone", "warning");
    await expect(alert).toContainText("Warning");
    await expect(alert).toContainText("merges every registered PR");
    await expect(alert).not.toContainText("[!WARNING]");
    await expect(docsPage.pageContent.locator("blockquote")).toHaveCount(0);
  });

  // 6b — Internal links navigate via pushState without triggering a popup.
  test("internal link navigates via pushState without page reload", async ({ docsPage, page }) => {
    await docsPage.goto();
    await docsPage.selectDoc("Getting Started");
    await expect(docsPage.internalLink).toBeVisible();

    let popupCreated = false;
    page.once("popup", () => { popupCreated = true; });

    await docsPage.internalLink.click();
    await page.waitForURL("**/docs/features");
    expect(popupCreated).toBe(false);
  });

  // 6c — External links open in a new tab; the current tab URL does not change.
  test("external link opens a new tab", async ({ docsPage, page }) => {
    await docsPage.goto();
    await docsPage.selectDoc("Getting Started");
    await expect(docsPage.externalLink).toBeVisible();

    const [popup] = await Promise.all([
      page.waitForEvent("popup"),
      docsPage.externalLink.click(),
    ]);
    await expect(popup).toBeDefined();
    // Current tab URL must not have changed.
    expect(page.url()).toContain("/docs/getting-started");
  });

  test("doc page content fills the available width (no bounded box)", async ({ docsPage }) => {
    await docsPage.goto();
    await docsPage.selectDoc("Getting Started");
    const content = docsPage.pageContent;
    await expect(content).toBeVisible();
    const box = await content.boundingBox();
    expect(box?.width).toBeGreaterThan(640);
  });

  // "Getting Started" fixture doc contains [Features Overview](/docs/features) — an internal link
  // guaranteed to be present, so there is no conditional skip here.
  test("internal link in doc content navigates in the same tab", async ({ docsPage, page }) => {
    await docsPage.goto();
    await docsPage.selectDoc("Getting Started");
    const internalLink = page.locator('[data-testid="docs-page-content"] a[href^="/"]').first();
    await expect(internalLink).toBeVisible();
    await internalLink.click();
    await expect(page).not.toHaveURL("/docs/getting-started");
  });

  // "Getting Started" fixture doc contains [project repository](https://github.com/...) — an external link
  // guaranteed to be present, so there is no conditional skip here.
  test("external link in doc content has target=_blank", async ({ docsPage, page }) => {
    await docsPage.goto();
    await docsPage.selectDoc("Getting Started");
    const externalLink = page.locator('[data-testid="docs-page-content"] a[href^="http"]').first();
    await expect(externalLink).toBeVisible();
    await expect(externalLink).toHaveAttribute("target", "_blank");
    await expect(externalLink).toHaveAttribute("rel", "noopener noreferrer");
  });

  test("a doc names the Documentation index above its title and links back to it", async ({ docsPage, page }) => {
    await docsPage.goto();
    await docsPage.selectDoc("Getting Started");

    await expect(docsPage.breadcrumb).toHaveText("Documentation");
    const crumb = (await docsPage.breadcrumb.boundingBox())!;
    const title = (await docsPage.pageTitle.boundingBox())!;
    expect(crumb.y + crumb.height).toBeLessThanOrEqual(title.y);

    await docsPage.breadcrumb.click();
    await expect(page).toHaveURL(/\/docs$/);
    await expect(docsPage.heading).toBeVisible();
  });

  test("a doc links to the docs before and after it in the index's order", async ({ docsPage, page, api }) => {
    const docs = (await api.listDocs()).sort((a, b) => a.order - b.order);
    expect(docs.length).toBeGreaterThanOrEqual(3);

    await page.goto(`/docs/${docs[1].slug}`);
    await expect(docsPage.pagerPrev).toContainText(docs[0].title);
    await expect(docsPage.pagerNext).toContainText(docs[2].title);

    await docsPage.pagerNext.click();
    await page.waitForURL(`**/docs/${docs[2].slug}`);
    await expect.poll(() => page.locator("main").evaluate((m) => m.scrollTop)).toBe(0);
    await expect(docsPage.pageTitle).toContainText(docs[2].title);
  });

  test("an unknown doc says it was not found, under one h1", async ({ docsPage, page }) => {
    await page.goto("/docs/no-such-doc");
    await expect(docsPage.notFound).toHaveText("Documentation page not found");
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  });
});

test.describe("Documentation — wide viewport", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a doc reads at a measure, not the whole sheet", async ({ docsPage }) => {
    await docsPage.goto();
    await docsPage.selectDoc("Getting Started");
    await expect(docsPage.pageContent).toBeVisible();

    const box = (await docsPage.pageContent.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(640);
    expect(box.width).toBeLessThanOrEqual(721);
  });
});
