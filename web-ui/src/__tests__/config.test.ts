import { afterEach, describe, expect, it, vi } from "vitest";

async function loadConfigWith(apiBaseUrl: string) {
  window.__APP_CONFIG__ = { apiBaseUrl, oidc: { url: "", realm: "", clientId: "" } };
  vi.resetModules();
  return (await import("@/config")).config;
}

describe("config", () => {
  afterEach(() => {
    delete window.__APP_CONFIG__;
  });

  it.each([
    ["/api/v1/", "/api/v1"],
    ["https://api.example.com/api/v1//", "https://api.example.com/api/v1"],
    ["/api/v1", "/api/v1"],
    ["/", ""],
  ])("reads the API base %s as %s, so no request path starts with //", async (raw, expected) => {
    expect((await loadConfigWith(raw)).apiBaseUrl).toBe(expected);
  });
});
