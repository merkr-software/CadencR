import { useCallback } from "react";
import { create } from "zustand";

/**
 * What the user unfolded in each conversation's Home tab. Kept outside the tab:
 * a conversation left for a while closes its side tabs, and coming back should
 * find it as it was.
 */
interface HomeDetailsState {
  open: Readonly<Record<string, boolean>>;
}

const useHomeDetailsStore = create<HomeDetailsState>(() => ({ open: {} }));

/** Whether one detail of a conversation's Home is unfolded, and its toggle. */
export function useHomeDetail(
  featureId: number,
  detail: string,
  openByDefault = false,
): readonly [open: boolean, toggle: () => void] {
  const key = `${featureId}:${detail}`;
  const open = useHomeDetailsStore((state) => state.open[key] ?? openByDefault);
  const toggle = useCallback((): void => {
    useHomeDetailsStore.setState((state) => ({
      open: { ...state.open, [key]: !(state.open[key] ?? openByDefault) },
    }));
  }, [key, openByDefault]);
  return [open, toggle];
}
