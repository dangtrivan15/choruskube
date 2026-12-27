import { test, expect } from "../fixtures";

test.describe("Reverse proxy path handling", () => {
  test("an escaped slash is not decoded into another API path", async ({ request }) => {
    // Decoded by the proxy, this would reach /api/v1/git-repos and answer 200.
    const res = await request.get("/api/v1/epics/..%2Fgit-repos");
    expect(res.status()).toBe(400);
  });

  test("escaped characters other than a slash reach the API as sent", async ({ request }) => {
    // An unknown docs slug answers 404; a 400 would mean the proxy or firewall rejected the escapes.
    const res = await request.get("/api/v1/docs/a%20b%23c%3Fd%2Be");
    expect(res.status()).toBe(404);
  });
});
