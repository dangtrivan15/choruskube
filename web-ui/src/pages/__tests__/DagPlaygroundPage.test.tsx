import { describe, it, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import DagPlaygroundPage from "@/pages/DagPlaygroundPage";
import { DAG_FIXTURES } from "@/lib/fixtures/dagFixtures";

vi.mock("@/components/runs/RunDag", () => ({
  default: ({ selectedNodeId }: { selectedNodeId?: string | null }) => (
    <div data-testid="mock-run-dag" data-selected={selectedNodeId ?? ""} />
  ),
}));

describe("DagPlaygroundPage", () => {
  it("passes ?node= to the DAG as the selected node", async () => {
    renderWithProviders(<DagPlaygroundPage />, {
      initialEntries: ["/dev/dag-playground?fixture=story_run&node=supervisor"],
    });
    expect(await screen.findByTestId("dag-fixture-picker")).toHaveValue("story_run");
    expect(screen.getByTestId("mock-run-dag")).toHaveAttribute("data-selected", "supervisor");
  });

  it("clears ?node= when the fixture changes, since the id belongs to the old fixture", async () => {
    renderWithProviders(<DagPlaygroundPage />, {
      initialEntries: ["/dev/dag-playground?fixture=story_run&node=supervisor"],
    });
    await userEvent.selectOptions(await screen.findByTestId("dag-fixture-picker"), "sparse_chain");
    expect(screen.getByTestId("mock-run-dag")).toHaveAttribute("data-selected", "");
  });

  it("offers every fixture, the declared ones and the legacy one", async () => {
    renderWithProviders(<DagPlaygroundPage />);
    const picker = await screen.findByTestId("dag-fixture-picker");
    const options = Array.from(picker.querySelectorAll("option")).map((o) => o.value);
    expect(options).toEqual(Object.keys(DAG_FIXTURES));
    expect(options).toEqual(
      expect.arrayContaining(["feature_development", "feature_development_legacy", "story_run", "sparse_chain", "dense_fanout"]),
    );
  });

  it("declares a kind on every edge of the declared fixtures and none on the legacy one", () => {
    for (const [key, run] of Object.entries(DAG_FIXTURES)) {
      const edges = run.graphSnapshot?.edges ?? [];
      const declared = edges.filter((e) => e.kind != null).length;
      expect(declared, key).toBe(key === "feature_development_legacy" ? 0 : edges.length);
    }
  });

  it("derives edge states: fired arrived, source done but unfired won't come, otherwise not yet", () => {
    const states = new Map((DAG_FIXTURES.story_run.edgeStates ?? []).map((s) => [s.templateEdgeId, s.state]));
    const state = (src: string, tgt: string, cond: string) => states.get(`e-${src}-${cond}-${tgt}`);
    expect(state("review", "supervisor", "escalate")).toBe("arrived");
    expect(state("review", "test", "approved")).toBe("wont_come");
    expect(state("supervisor", "build", "route:build")).toBe("arrived");
    expect(state("build", "review", "built")).toBe("not_yet");
    expect(DAG_FIXTURES.feature_development_legacy.edgeStates).toBeUndefined();
  });
});
