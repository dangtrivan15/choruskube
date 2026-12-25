import type { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BoardStateContext, useBoardCardExpanded, useBoardStateValue } from "@/hooks/useBoardState";

function Probe({ id, initial, testId = id }: { id: string; initial?: boolean; testId?: string }) {
  const [expanded, setExpanded] = useBoardCardExpanded(id, initial);
  return (
    <button data-testid={testId} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {id}
    </button>
  );
}

function Provider({ children }: { children: ReactNode }) {
  const value = useBoardStateValue();
  return <BoardStateContext.Provider value={value}>{children}</BoardStateContext.Provider>;
}

const expandedOf = (testId: string) => screen.getByTestId(testId).getAttribute("aria-expanded");

describe("useBoardCardExpanded", () => {
  it("outside a Board, expansion is local state", () => {
    render(
      <>
        <Probe id="a" testId="first" />
        <Probe id="a" testId="second" />
      </>,
    );
    fireEvent.click(screen.getByTestId("first"));
    expect(expandedOf("first")).toBe("true");
    expect(expandedOf("second")).toBe("false");
  });

  it("inside a provider, a choice outlives the component that made it", () => {
    const tree = (shown: boolean) => <Provider>{shown && <Probe id="a" />}</Provider>;
    const { rerender } = render(tree(true));
    fireEvent.click(screen.getByTestId("a"));
    expect(expandedOf("a")).toBe("true");

    rerender(tree(false));
    expect(screen.queryByTestId("a")).not.toBeInTheDocument();
    rerender(tree(true));
    expect(expandedOf("a")).toBe("true");
  });

  it("initial applies until the first choice, and is recorded at mount", () => {
    const tree = (shown: boolean, initial: boolean) => <Provider>{shown && <Probe id="a" initial={initial} />}</Provider>;
    const { rerender } = render(tree(true, true));
    expect(expandedOf("a")).toBe("true");

    // Remounted where `initial` is false (another lane), the card stays open.
    rerender(tree(false, true));
    rerender(tree(true, false));
    expect(expandedOf("a")).toBe("true");

    fireEvent.click(screen.getByTestId("a"));
    rerender(tree(false, true));
    rerender(tree(true, true));
    expect(expandedOf("a")).toBe("false");
  });

  it("a later initial does not re-expand a mounted card", () => {
    const tree = (initial: boolean) => <Provider><Probe id="a" initial={initial} /></Provider>;
    const { rerender } = render(tree(false));
    rerender(tree(true));
    expect(expandedOf("a")).toBe("false");
  });

  it("two cards keep separate choices", () => {
    render(
      <Provider>
        <Probe id="a" />
        <Probe id="b" />
      </Provider>,
    );
    fireEvent.click(screen.getByTestId("a"));
    expect(expandedOf("a")).toBe("true");
    expect(expandedOf("b")).toBe("false");
  });
});
