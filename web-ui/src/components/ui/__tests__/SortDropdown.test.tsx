import { useState } from "react";
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SortDropdown from "../SortDropdown";
import type { SortParam } from "@/lib/types";

const OPTIONS = [
  { label: "Newest first", field: "createdAt", direction: "desc" as const },
  { label: "Name A-Z", field: "name", direction: "asc" as const },
];

const shown = () => screen.getByTestId("sort-dropdown").querySelector('[data-slot="select-value"]')!.textContent;

function Harness({ initial = null }: { initial?: SortParam | null }) {
  const [sort, setSort] = useState<SortParam | null>(initial);
  return <SortDropdown options={OPTIONS} currentSort={sort} onSort={setSort} />;
}

describe("SortDropdown", () => {
  it("names the default sort at rest", () => {
    render(<Harness />);
    expect(shown()).toBe("Default sort");
  });

  it("names the order it was given", () => {
    render(<Harness initial={{ field: "name", direction: "asc" }} />);
    expect(shown()).toBe("Name A-Z");
  });

  it("names the order a person picks, then the default again", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<Harness />);

    await user.click(screen.getByTestId("sort-dropdown"));
    await user.click(await screen.findByRole("option", { name: "Newest first" }));
    expect(shown()).toBe("Newest first");

    await user.click(screen.getByTestId("sort-dropdown"));
    await user.click(await screen.findByRole("option", { name: "Default sort" }));
    expect(shown()).toBe("Default sort");
  });
});
