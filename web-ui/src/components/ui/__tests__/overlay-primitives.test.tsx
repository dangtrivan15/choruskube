import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { Dialog, DialogBody, DialogContent, DialogError, DialogFooter, DialogTitle } from "../dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "../popover";
import { Select, SelectContent, SelectItem, SelectTrigger } from "../select";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../tooltip";
import BottomSheet from "../BottomSheet";
import MobileDrawer from "@/components/layout/MobileDrawer";
import CommandPalette from "@/components/layout/CommandPalette";
import { renderWithProviders } from "@/__tests__/test-utils";

vi.mock("@/components/AuthProvider", () => ({
  useAuth: vi.fn(() => ({ organizationId: undefined, actingAsPlatformAdmin: false })),
}));

// Built from parts so the repo-wide grep for retired tw-animate classes stays empty.
const LEGACY = new RegExp(["animate-", "fade-", "zoom-", "slide-", "ring-1", "duration-"].map((p) => (p === "ring-1" || p === "duration-" ? p : `${p}(in|out)`)).join("|"));

function expectRecipe(el: Element | null, motion: string) {
  expect(el).not.toBeNull();
  const cls = el!.className;
  expect(cls).toContain("bg-popover");
  expect(cls).toContain("shadow-overlay");
  expect(cls).toContain(motion);
  expect(cls).not.toMatch(LEGACY);
}

describe("overlay primitives sit on the overlay tier", () => {
  it("dialog", () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>t</DialogTitle>
        </DialogContent>
      </Dialog>
    );
    const popup = document.querySelector('[data-slot="dialog-content"]');
    expectRecipe(popup, "motion-dialog");
    expect(popup!.className).toContain("rounded-xl");
    const backdrop = document.querySelector('[data-slot="dialog-overlay"]')!;
    expect(backdrop.className).toContain("bg-backdrop");
    expect(backdrop.className).toContain("motion-backdrop");
    expect(backdrop.className).not.toMatch(LEGACY);
  });

  it("dialog footer is a wash with no rule above it", () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>t</DialogTitle>
          <DialogFooter>f</DialogFooter>
        </DialogContent>
      </Dialog>
    );
    const tokens = document.querySelector('[data-slot="dialog-footer"]')!.className.split(/\s+/);
    expect(tokens).toContain("bg-wash");
    expect(tokens.filter((t) => t.startsWith("border") || t.startsWith("bg-muted"))).toEqual([]);
  });

  it("dropdown menu", () => {
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>o</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>a</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
    expectRecipe(document.querySelector('[data-slot="dropdown-menu-content"]'), "motion-popup");
  });

  it("popover", () => {
    render(
      <Popover open>
        <PopoverTrigger>p</PopoverTrigger>
        <PopoverContent aria-label="Run details">body</PopoverContent>
      </Popover>
    );
    const popup = document.querySelector('[data-slot="popover-content"]');
    expect(popup).toHaveAccessibleName("Run details");
    expectRecipe(popup, "motion-popup");
    expect(popup).toHaveAttribute("role", "dialog");
  });

  it("select", () => {
    render(
      <Select open>
        <SelectTrigger>s</SelectTrigger>
        <SelectContent>
          <SelectItem value="a">a</SelectItem>
        </SelectContent>
      </Select>
    );
    expectRecipe(document.querySelector('[data-slot="select-content"]'), "motion-popup");
  });

  it("tooltip", () => {
    render(
      <TooltipProvider>
        <Tooltip open>
          <TooltipTrigger>t</TooltipTrigger>
          <TooltipContent>tip</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
    const popup = document.querySelector('[data-slot="tooltip-content"]');
    expectRecipe(popup, "motion-popup");
    expect(popup!.className).not.toContain("bg-foreground");
  });

  it("bottom sheet", () => {
    render(
      <BottomSheet open onOpenChange={vi.fn()} title="Run" data-testid="sheet">
        body
      </BottomSheet>
    );
    const popup = screen.getByTestId("sheet");
    expectRecipe(popup, "motion-sheet");
    expect(popup.className).not.toContain("border-t");
    const header = screen.getByText("Run").parentElement!;
    expect(header.className.split(/\s+/).filter((t) => t.startsWith("border"))).toEqual([]);
    const backdrop = document.querySelector(".bg-backdrop")!;
    expect(backdrop.className).toContain("motion-backdrop");
    expect(backdrop.className).not.toMatch(LEGACY);
  });

  it("mobile drawer", () => {
    render(
      <MobileDrawer open onOpenChange={vi.fn()}>
        x
      </MobileDrawer>
    );
    const panel = screen.getByLabelText("Navigation");
    expectRecipe(panel, "motion-drawer");
    expect(panel.className).not.toMatch(/transition-transform|will-change|translate/);
  });

  it("command palette never animates", () => {
    renderWithProviders(<CommandPalette open onOpenChange={vi.fn()} onExecute={vi.fn()} />);
    const popup = screen.getByRole("dialog");
    expect(popup.className).toContain("bg-popover");
    expect(popup.className).toContain("shadow-overlay");
    expect(popup.className).not.toContain("motion-");
    expect(popup.className).not.toMatch(LEGACY);
    const backdrop = document.querySelector(".bg-backdrop")!;
    expect(backdrop.className).not.toContain("motion-");
  });
});

describe("dialog body and error blocks", () => {
  it("DialogBody scrolls and DialogError alerts", () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>t</DialogTitle>
          <DialogBody>body</DialogBody>
          <DialogError>boom</DialogError>
        </DialogContent>
      </Dialog>
    );
    const body = document.querySelector('[data-slot="dialog-body"]')!;
    for (const t of ["-mx-4", "flex", "min-h-0", "flex-1", "flex-col", "gap-4", "overflow-y-auto", "px-4", "py-2"]) {
      expect(body.className).toContain(t);
    }
    const err = screen.getByRole("alert");
    expect(err).toHaveTextContent("boom");
    expect(err).toHaveAttribute("data-slot", "dialog-error");
    expect(err.className).toContain("text-destructive");
  });
});
