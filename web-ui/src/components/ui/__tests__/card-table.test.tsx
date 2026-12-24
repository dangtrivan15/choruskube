import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { Card } from "../card";
import { Table, TableBody, TableRow, TableCell } from "../table";

describe("Card", () => {
  it("is a borderless well", () => {
    render(<Card data-testid="card" />);
    const cls = screen.getByTestId("card").className;
    expect(cls).toContain("bg-well");
    expect(cls.split(/\s+/)).not.toContain("border");
    expect(cls).not.toContain("shadow-sm");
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
});
