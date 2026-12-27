import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { createTestHookWrapper } from "@/__tests__/test-utils";

vi.mock("@/lib/api", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")), api: { get: vi.fn() } }));

import { api } from "@/lib/api";
import { useEpic } from "@/hooks/useEpics";
import { useStory } from "@/hooks/useStories";
import { useTask } from "@/hooks/useTasks";

const mockGet = api.get as unknown as ReturnType<typeof vi.fn>;

describe("a single-item hook builds its path from an encoded id", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGet.mockResolvedValue({});
  });

  it.each([
    ["epics", useEpic],
    ["stories", useStory],
    ["tasks", useTask],
  ] as const)("%s", async (kind, hook) => {
    const { wrapper } = createTestHookWrapper();
    renderHook(() => hook("../runs/x?y=1"), { wrapper });

    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    expect(mockGet).toHaveBeenCalledWith(`/${kind}/..%2Fruns%2Fx%3Fy%3D1`);
  });
});
