import { describe, it, expect } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import RepoDependencyGraph from "@/components/repo-groups/RepoDependencyGraph";
import type { RepoGroupMember } from "@/lib/types";

// Real React Flow, unlike RepoDependencyGraph.test.tsx: what is under test is how React Flow
// shows the nodes it is handed. happy-dom never lays anything out, so React Flow can never
// measure a node here, and a node it has to measure before showing stays hidden.

const members: RepoGroupMember[] = [
  { gitRepoId: "r1", name: "alpha", position: 0 },
  { gitRepoId: "r2", name: "beta", position: 1 },
];

function dots() {
  return ["out-r1", "in-r1", "out-r2", "in-r2"].map((dot) =>
    screen.getByTestId(`repo-dependency-${dot}`),
  );
}

describe("RepoDependencyGraph inside React Flow", () => {
  it("keepsEveryDotVisibleWhenANewArrowMovesTheBoxes", async () => {
    const onChange = () => {};
    const { container, rerender } = render(
      <RepoDependencyGraph members={members} dependencies={[]} onChange={onChange} />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("repo-dependency-graph")).toHaveAttribute("data-layout-ready", "true"),
    );
    const beta = container.querySelector<HTMLElement>('.react-flow__node[data-id="r2"]')!;
    const besideAlpha = beta.style.transform;

    rerender(
      <RepoDependencyGraph
        members={members}
        dependencies={[{ repoId: "r1", dependsOnRepoIds: ["r2"] }]}
        onChange={onChange}
      />,
    );
    // The new layout has landed once beta has moved below alpha.
    await waitFor(() => expect(beta.style.transform).not.toBe(besideAlpha));

    for (const dot of dots()) expect(dot).toBeVisible();
  });
});
