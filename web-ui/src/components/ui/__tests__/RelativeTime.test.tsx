import { act, render, screen } from "@testing-library/react";
import { format } from "date-fns";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RelativeTime } from "../RelativeTime";

const T0 = new Date("2026-12-25T12:00:00Z");
const minutesAgo = (m: number) => new Date(T0.getTime() - m * 60_000);

describe("RelativeTime", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("says how long ago, in a time element titled with the absolute time", () => {
    const date = minutesAgo(4);
    render(<RelativeTime date={date} data-testid="t" />);
    const el = screen.getByTestId("t");
    expect(el.tagName).toBe("TIME");
    expect(el).toHaveTextContent("4 minutes ago");
    expect(el).toHaveAttribute("dateTime", date.toISOString());
    expect(el).toHaveAttribute("title", format(date, "MMM d, HH:mm:ss"));
  });

  it("a prefix and no suffix read as one sentence", () => {
    render(<RelativeTime date={minutesAgo(4)} prefix="waiting" addSuffix={false} data-testid="t" />);
    const el = screen.getByTestId("t");
    expect(el.textContent).toBe("waiting 4 minutes");
    expect(el.childNodes).toHaveLength(1);
  });

  it("ticks without a re-render from its parent", () => {
    render(<RelativeTime date={minutesAgo(4)} data-testid="t" />);
    act(() => {
      vi.advanceTimersByTime(120_000);
    });
    expect(screen.getByTestId("t")).toHaveTextContent("6 minutes ago");
  });

  it("takes an ISO string, a number or a Date", () => {
    const d = minutesAgo(4);
    render(
      <>
        <RelativeTime date={d.toISOString()} data-testid="s" />
        <RelativeTime date={d.getTime()} data-testid="n" />
        <RelativeTime date={d} data-testid="d" />
      </>,
    );
    for (const id of ["s", "n", "d"]) expect(screen.getByTestId(id)).toHaveTextContent("4 minutes ago");
  });

  it("passes a string date through to dateTime unchanged and normalises the others", () => {
    const d = minutesAgo(4);
    const raw = "2026-12-25T11:56:00+00:00";
    render(
      <>
        <RelativeTime date={raw} data-testid="s" />
        <RelativeTime date={d.getTime()} data-testid="n" />
      </>,
    );
    expect(screen.getByTestId("s")).toHaveAttribute("dateTime", raw);
    expect(screen.getByTestId("n")).toHaveAttribute("dateTime", d.toISOString());
  });

  it("a date slightly in the future never reads as in the future", () => {
    render(<RelativeTime date={new Date(T0.getTime() + 5_000)} data-testid="t" />);
    expect(screen.getByTestId("t").textContent).not.toMatch(/^in /);
    expect(screen.getByTestId("t")).toHaveTextContent("less than a minute ago");
  });
});
