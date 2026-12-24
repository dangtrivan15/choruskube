import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { Field, fieldHintId } from "@/components/ui/field";
import { Label, type LabelVariant } from "@/components/ui/label";
import { Input } from "@/components/ui/input";

describe("Field", () => {
  it("names the control and marks required", () => {
    const { container } = render(
      <Field label="Title" htmlFor="t" required>
        <Input id="t" />
      </Field>,
    );
    expect(screen.getByLabelText("Title *")).toBe(container.querySelector("#t"));
    expect(container.querySelector('label[for="t"] span.text-destructive')).toHaveTextContent("*");
    const root = container.querySelector('[data-slot="field"]');
    expect(root).toHaveClass("flex", "flex-col", "gap-1");
  });

  it("renders the description as the hint", () => {
    const { container } = render(
      <Field label="Title" htmlFor="t" description="Help">
        <Input id="t" aria-describedby={fieldHintId("t")} />
      </Field>,
    );
    expect(container.querySelector("#t-hint")).toHaveTextContent("Help");
    expect(fieldHintId("t")).toBe("t-hint");
  });

  it("puts the label after the control when horizontal", () => {
    const { container } = render(
      <Field label="Title" htmlFor="t" orientation="horizontal">
        <Input id="t" />
      </Field>,
    );
    const input = container.querySelector("#t") as Element;
    const label = container.querySelector("label") as Element;
    expect(input.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("Label", () => {
  it.each<[LabelVariant, string]>([
    ["default", "font-medium"],
    ["plain", "text-sm"],
    ["eyebrow", "uppercase"],
    ["muted", "text-muted-foreground"],
  ])("variant %s", (variant, cls) => {
    render(<Label variant={variant}>Name</Label>);
    expect(screen.getByText("Name")).toHaveClass(cls);
    expect(screen.getByText("Name")).toHaveAttribute("data-slot", "label");
  });
});
