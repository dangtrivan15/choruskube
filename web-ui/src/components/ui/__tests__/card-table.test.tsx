import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { Card } from "../card";
import { Table, TableBody, TableEmptyRow, TableRow, TableCell } from "../table";

describe("Card", () => {
  it("is a borderless well", () => {
    render(<Card data-testid="card" />);
    const cls = screen.getByTestId("card").className;
    expect(cls).toContain("bg-well");
    expect(cls.split(/\s+/)).not.toContain("border");
    expect(cls).not.toContain("shadow-sm");
  });
  it("renders through render, keeping the well, the slot and the ref", () => {
    const ref = vi.fn();
    render(<Card render={<a href="/x" />} ref={ref} data-testid="c">x</Card>);
    const el = screen.getByTestId("c");
    expect(el.tagName).toBe("A");
    expect(el).toHaveAttribute("data-slot", "card");
    expect(el.className).toContain("bg-well");
    expect(ref).toHaveBeenCalledWith(el);
  });
  it("lifts only when interactive", () => {
    render(<><Card data-testid="a" /><Card interactive data-testid="b" /></>);
    expect(screen.getByTestId("a").className).not.toContain("hover-lift");
    expect(screen.getByTestId("b").className).toContain("hover-lift");
  });
  it("every Card carries the nested-surface variant", () => {
    render(<Card data-testid="c" />);
    expect(screen.getByTestId("c").className).toContain("in-data-[slot=card]:bg-card");
  });
});

describe("TableRow", () => {
  it("washes on hover with no divider", () => {
    render(
      <Table>
        <TableBody>
          <TableRow data-testid="row">
            <TableCell>x</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    );
    const tokens = screen.getByTestId("row").className.split(/\s+/);
    expect(tokens).toContain("hover:bg-wash");
    expect(tokens).toContain("data-[state=selected]:bg-wash");
    expect(tokens).not.toContain("data-[state=selected]:bg-wash-strong");
    expect(tokens).not.toContain("border-b");
  });

  it("the wash switches instantly, so a keyboard scroll under a resting pointer never animates", () => {
    render(
      <Table>
        <TableBody>
          <TableRow data-testid="row">
            <TableCell>x</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    );
    expect(screen.getByTestId("row").className).not.toMatch(/\btransition/);
  });
});

describe("TableEmptyRow", () => {
  it("spans the table, keeps its test id and centres muted copy", () => {
    render(
      <Table>
        <TableBody>
          <TableEmptyRow colSpan={5} data-testid="empty-cell">
            Nothing here
          </TableEmptyRow>
        </TableBody>
      </Table>,
    );
    const cell = screen.getByTestId("empty-cell");
    expect(cell).toHaveAttribute("colspan", "5");
    expect(cell).toHaveTextContent("Nothing here");
    expect(cell.className).toContain("h-24");
    expect(cell.className).toContain("text-center");
  });
});
