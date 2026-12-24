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
    const cls = screen.getByTestId("row").className;
    expect(cls).toContain("hover:bg-wash");
    expect(cls).toContain("data-[state=selected]:bg-wash");
    expect(cls.split(/\s+/)).not.toContain("border-b");
  });
});
