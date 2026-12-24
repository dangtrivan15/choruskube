import { createContext, useContext, useLayoutEffect } from "react";

interface MainLayoutContextValue {
  setFullBleed(on: boolean): void;
}

const MainLayoutContext = createContext<MainLayoutContextValue>({
  setFullBleed: () => {},
});

export const MainLayoutProvider = MainLayoutContext.Provider;

/**
 * Opts the calling page into a non-scrolling `<main>`, so a canvas page (run detail)
 * owns its scroll regions. A layout effect (not a plain effect) sets it before paint,
 * so the page never flashes the scrolling main for one frame.
 */
export function useFullBleedMain(): void {
  const { setFullBleed } = useContext(MainLayoutContext);
  useLayoutEffect(() => {
    setFullBleed(true);
    return () => setFullBleed(false);
  }, [setFullBleed]);
}
