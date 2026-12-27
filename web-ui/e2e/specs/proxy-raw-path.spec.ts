import { test, expect } from "../fixtures";

test.describe("Reverse proxy path handling", () => {
  test("an escaped slash is not decoded into another API path", async ({ request }) => {
    // Decoded by the proxy, this would reach /api/v1/git-repos and answer 200.
    const res = await request.get("/api/v1/epics/..%2Fgit-repos");
    expect(res.status()).toBe(400);
  });
});
