import { describe, it, expect, vi } from "vitest";
import { retryTransientFailures } from "@/lib/queryRetry";

const options = vi.hoisted(() => ({ captured: undefined as unknown }));

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  class SpyClient extends actual.QueryClient {
    constructor(config?: ConstructorParameters<typeof actual.QueryClient>[0]) {
      super(config);
      options.captured = config;
    }
  }
  return { ...actual, QueryClient: SpyClient };
});

describe("App query client", () => {
  it("retries queries with retryTransientFailures and leaves mutations alone", async () => {
    await import("@/App");
    const config = options.captured as {
      defaultOptions: { queries: { retry: unknown }; mutations?: unknown };
    };
    expect(config.defaultOptions.queries.retry).toBe(retryTransientFailures);
    expect(config.defaultOptions.mutations).toBeUndefined();
  });
});
