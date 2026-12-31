import { createContext, useContext, useMemo, type ReactElement, type ReactNode } from "react";
import { useHomeSections } from "@/hooks/useHomeSections";
import type { HomeSectionId } from "@/lib/home/home-sections";

const NONE: ReadonlySet<HomeSectionId> = new Set();

const HomeBesideContext = createContext<ReadonlySet<HomeSectionId>>(NONE);

/**
 * Tells the agent's tab what Home shows next to it. `beside`: both tabs are on
 * screen at once, so neither behind another tab nor folded in a pop pane.
 */
export function HomeBesideProvider({
  beside,
  children,
}: {
  beside: boolean;
  children: ReactNode;
}): ReactElement {
  const { order, hidden, isReady } = useHomeSections({ enabled: beside });
  const shown = useMemo(
    () => (beside && isReady ? new Set(order.filter((id) => !hidden.has(id))) : NONE),
    [beside, hidden, isReady, order],
  );
  return <HomeBesideContext.Provider value={shown}>{children}</HomeBesideContext.Provider>;
}

/**
 * The sections Home shows right beside the agent; none when it is not on
 * screen with it. The composer leaves out what they already say: a section the
 * user hides in Home comes back to it.
 */
export function useHomeBeside(): ReadonlySet<HomeSectionId> {
  return useContext(HomeBesideContext);
}
