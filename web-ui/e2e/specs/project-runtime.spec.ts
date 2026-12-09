import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";
import { clickOption } from "../helpers/select";

/**
 * A project's agent runtime: pick it in the edit dialog, reload, and see it persisted.
 * The repo lists sorted by url at 20 a page, so its host starts with "0" to land on page 1.
 */
test.describe("Project agent runtime", () => {
  let repoId: string | undefined;

  test.afterEach(async ({ api }) => {
    if (repoId) await api.deleteGitRepo(repoId).catch(() => {});
    repoId = undefined;
  });

  test("picking a runtime in the edit dialog persists across a reload", async ({ page, api }) => {
    const name = uniqueName("e2e-runtime");
    const repo = await api.createGitRepo({ url: `https://0-runtime.invalid/${name}.git` });
    repoId = repo.id;

    await page.goto("/git-repos");
    await page.getByRole("button", { name: /^repositories$/i }).click();
    const row = page.getByRole("row").filter({ hasText: name });
    await row.getByTestId("repo-edit-button").click();

    await page.getByTestId("runtime-select").click();
    await clickOption(page.getByTestId("runtime-option-claude-code"));
    await page.getByRole("button", { name: /^save$/i }).click();
    await expect(page.getByRole("heading", { name: /edit git repo/i })).toBeHidden();

    await page.reload();
    await page.getByRole("button", { name: /^repositories$/i }).click();
    await page.getByRole("row").filter({ hasText: name }).getByTestId("repo-edit-button").click();
    const runtimeSelect = page.getByTestId("runtime-select");
    await expect(runtimeSelect).toContainText("claude-code");
    await expect(runtimeSelect).not.toContainText(/default/i);

    expect((await api.getGitRepo(repo.id)).runtime).toBe("claude-code");
  });
});
