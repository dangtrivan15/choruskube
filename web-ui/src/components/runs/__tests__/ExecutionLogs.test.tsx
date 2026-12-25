import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import ExecutionLogs from "../ExecutionLogs";

vi.mock("@/hooks/useRuns", () => ({
  useNodeLogs: vi.fn(),
}));

import { useNodeLogs } from "@/hooks/useRuns";

const mockUseNodeLogs = useNodeLogs as ReturnType<typeof vi.fn>;

describe("ExecutionLogs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows loading state", () => {
    mockUseNodeLogs.mockReturnValue({ data: undefined, isLoading: true });
    renderWithProviders(
      <ExecutionLogs runId="r1" nodeExecId="e1" isActive={true} />
    );

    expect(screen.getByRole("status")).toHaveTextContent("Loading logs...");
    expect(screen.getByRole("status")).toHaveClass("justify-center");
  });

  it("shows empty state when no logs", () => {
    mockUseNodeLogs.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(
      <ExecutionLogs runId="r1" nodeExecId="e1" isActive={true} />
    );

    expect(screen.getByText("No logs available.")).toBeInTheDocument();
  });

  it("shows empty state when logs is undefined", () => {
    mockUseNodeLogs.mockReturnValue({ data: undefined, isLoading: false });
    renderWithProviders(
      <ExecutionLogs runId="r1" nodeExecId="e1" isActive={false} />
    );

    expect(screen.getByText("No logs available.")).toBeInTheDocument();
  });

  it("renders log entries with timestamp, level, and message", () => {
    const logs = [
      {
        id: "log-1",
        level: "info",
        message: "Starting execution",
        timestamp: "2026-03-01T10:30:45.123Z",
      },
      {
        id: "log-2",
        level: "warn",
        message: "Retrying request",
        timestamp: "2026-03-01T10:30:46.456Z",
      },
      {
        id: "log-3",
        level: "error",
        message: "Failed to connect",
        timestamp: "2026-03-01T10:30:47.789Z",
      },
    ];
    mockUseNodeLogs.mockReturnValue({ data: logs, isLoading: false });
    renderWithProviders(
      <ExecutionLogs runId="r1" nodeExecId="e1" isActive={true} />
    );

    // Messages
    expect(screen.getByText("Starting execution")).toBeInTheDocument();
    expect(screen.getByText("Retrying request")).toBeInTheDocument();
    expect(screen.getByText("Failed to connect")).toBeInTheDocument();

    // Levels
    expect(screen.getByText("info")).toBeInTheDocument();
    expect(screen.getByText("warn")).toBeInTheDocument();
    expect(screen.getByText("error")).toBeInTheDocument();
  });

  it("renders per-level border, label color/weight and icon for info/warn/error", () => {
    const logs = [
      { id: "log-1", level: "info", message: "Starting execution", timestamp: "2026-03-01T10:30:45.123Z" },
      { id: "log-2", level: "warn", message: "Retrying request", timestamp: "2026-03-01T10:30:46.456Z" },
      { id: "log-3", level: "error", message: "Failed to connect", timestamp: "2026-03-01T10:30:47.789Z" },
    ];
    mockUseNodeLogs.mockReturnValue({ data: logs, isLoading: false });
    renderWithProviders(
      <ExecutionLogs runId="r1" nodeExecId="e1" isActive={true} />
    );

    const rows = screen.getAllByTestId("log-row");
    expect(rows).toHaveLength(3);

    const expectations: Record<string, { border: string; icon: string; weight?: string }> = {
      info: { border: "border-status-info", icon: "text-status-info" },
      warn: { border: "border-status-warning", icon: "text-status-warning", weight: "font-medium" },
      error: { border: "border-status-error", icon: "text-status-error", weight: "font-semibold" },
    };

    for (const row of rows) {
      const level = row.getAttribute("data-level")!;
      const { border, icon, weight } = expectations[level];
      expect(row).toHaveClass(border);

      const label = row.querySelector('[data-testid="log-level"]')!;
      expect(label).toHaveClass("text-foreground");
      expect(label.className).not.toMatch(/text-status-/);
      if (weight) expect(label).toHaveClass(weight);

      const svg = row.querySelector("svg[aria-hidden]");
      expect(svg).not.toBeNull();
      expect(svg?.getAttribute("class")).toContain(icon);
    }
  });

  it("the block sits on the wash at full width, not a Card, and each row keeps its level stripe", () => {
    mockUseNodeLogs.mockReturnValue({
      data: [{ id: "l1", level: "info", message: "m", timestamp: "2026-03-01T10:30:45.123Z" }],
      isLoading: false,
    });
    renderWithProviders(<ExecutionLogs runId="r1" nodeExecId="e1" isActive={true} />);

    const logs = screen.getByTestId("execution-logs");
    expect(logs).not.toHaveAttribute("data-slot", "card");
    expect(logs).toHaveClass("bg-wash");
    expect(logs).not.toHaveClass("bg-well");
    expect(logs.className).not.toMatch(/\bborder\b/);
    for (const row of screen.getAllByTestId("log-row")) expect(row).toHaveClass("border-l-2");
  });

  it("a row is one inline flow, so a long message wraps under its timestamp", () => {
    mockUseNodeLogs.mockReturnValue({
      data: [{ id: "l1", level: "info", message: "m".repeat(300), timestamp: "2026-03-01T10:30:45.123Z" }],
      isLoading: false,
    });
    renderWithProviders(<ExecutionLogs runId="r1" nodeExecId="e1" isActive={true} />);

    const row = screen.getByTestId("log-row");
    expect(row.className).not.toMatch(/(^|\s)flex(\s|$)/);
    expect(row).toHaveClass("wrap-anywhere", "whitespace-pre-wrap");
  });

  it("a tinted warn or error row reads its timestamp in foreground ink; an untinted info row keeps muted", () => {
    const ts = "2026-03-01T10:30:45.123Z";
    mockUseNodeLogs.mockReturnValue({
      data: [
        { id: "i", level: "info", message: "m-info", timestamp: ts },
        { id: "w", level: "warn", message: "m-warn", timestamp: ts },
        { id: "e", level: "error", message: "m-error", timestamp: ts },
      ],
      isLoading: false,
    });
    renderWithProviders(<ExecutionLogs runId="r1" nodeExecId="e1" isActive={true} />);

    const stamp = (level: string) =>
      screen.getAllByTestId("log-row").find((r) => r.dataset.level === level)!.firstElementChild!;
    for (const level of ["warn", "error"]) {
      expect(stamp(level)).toHaveClass("text-foreground");
      expect(stamp(level).className).not.toContain("text-muted-foreground");
    }
    expect(stamp("info")).toHaveClass("text-muted-foreground");
  });

  it("a failed load shows Retry, and Retry refetches", async () => {
    const user = userEvent.setup();
    const refetch = vi.fn().mockResolvedValue(undefined);
    mockUseNodeLogs.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch });
    renderWithProviders(<ExecutionLogs runId="r1" nodeExecId="e1" isActive={true} />);

    expect(screen.getByText("Failed to load logs.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("falls back to the neutral treatment for an unrecognized level, without crashing", () => {
    const logs = [
      { id: "log-1", level: "debug", message: "Trace point hit", timestamp: "2026-03-01T10:30:45.123Z" },
    ];
    mockUseNodeLogs.mockReturnValue({ data: logs, isLoading: false });
    renderWithProviders(
      <ExecutionLogs runId="r1" nodeExecId="e1" isActive={true} />
    );

    const row = screen.getByTestId("log-row");
    expect(row).toHaveAttribute("data-level", "debug");
    expect(row).toHaveClass("border-status-neutral");
    expect(screen.getByTestId("log-level")).toHaveClass("text-foreground");
    expect(screen.getByText("Trace point hit")).toBeInTheDocument();
  });

  it("keeps the message in the default foreground, never a severity color", () => {
    const logs = [
      { id: "log-1", level: "error", message: "Failed to connect", timestamp: "2026-03-01T10:30:47.789Z" },
    ];
    mockUseNodeLogs.mockReturnValue({ data: logs, isLoading: false });
    renderWithProviders(
      <ExecutionLogs runId="r1" nodeExecId="e1" isActive={true} />
    );

    const message = screen.getByText("Failed to connect");
    expect(message.className).not.toMatch(/text-status-/);
  });

  it("passes correct params to useNodeLogs", () => {
    mockUseNodeLogs.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(
      <ExecutionLogs runId="run-abc" nodeExecId="exec-def" isActive={true} />
    );

    expect(mockUseNodeLogs).toHaveBeenCalledWith("run-abc", "exec-def", true);
  });

  it("passes isActive=false to useNodeLogs", () => {
    mockUseNodeLogs.mockReturnValue({ data: undefined, isLoading: false });
    renderWithProviders(
      <ExecutionLogs runId="run-abc" nodeExecId="exec-def" isActive={false} />
    );

    expect(mockUseNodeLogs).toHaveBeenCalledWith("run-abc", "exec-def", false);
  });
});
