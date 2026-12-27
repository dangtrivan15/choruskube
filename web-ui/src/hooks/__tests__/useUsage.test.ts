import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import type { Query } from "@tanstack/react-query";
import { createTestHookWrapper } from "@/__tests__/test-utils";

vi.mock("@/lib/api", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")),
  api: { get: vi.fn() },
  ApiError: class ApiError extends Error {
    status: number;
    body: unknown;
    constructor(status: number, body: unknown) {
      super(`API error ${status}`);
      this.status = status;
      this.body = body;
    }
  },
}));

import { api, ApiError } from "@/lib/api";
import { useUsageSummary } from "@/hooks/useUsage";

const mockApi = api as unknown as { get: ReturnType<typeof vi.fn> };

function pollInterval(interval: unknown, data: unknown) {
  if (typeof interval !== "function") return interval;
  return interval({ state: { data } } as Query);
}

describe("useUsageSummary", () => {
  beforeEach(() => {
    mockApi.get.mockReset();
  });

  it("reads a 404 as no quotas, asks once and stops polling", async () => {
    mockApi.get.mockRejectedValue(new ApiError(404, ""));
    const { wrapper, queryClient } = createTestHookWrapper();

    const { result } = renderHook(() => useUsageSummary("org-1"), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toBeNull();
    expect(mockApi.get).toHaveBeenCalledTimes(1);
    expect(mockApi.get).toHaveBeenCalledWith("/organizations/org-1/usage");
    const options = queryClient.getQueryCache().find({ queryKey: ["usage", "org-1"] })?.options as
      | { refetchInterval?: unknown }
      | undefined;
    const interval = options?.refetchInterval;
    expect(pollInterval(interval, null)).toBe(false);
    expect(pollInterval(interval, { organizationId: "org-1" })).toBe(60_000);
  });

  it("still errors on a 500", async () => {
    mockApi.get.mockRejectedValue(new ApiError(500, ""));
    const { wrapper } = createTestHookWrapper();

    const { result } = renderHook(() => useUsageSummary("org-1"), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });

  it("does not ask without an org", () => {
    const { wrapper } = createTestHookWrapper();
    const { result } = renderHook(() => useUsageSummary(undefined), { wrapper });
    expect(result.current.fetchStatus).toBe("idle");
    expect(mockApi.get).not.toHaveBeenCalled();
  });
});
