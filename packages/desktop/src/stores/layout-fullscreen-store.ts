import { create } from "zustand";

interface LayoutFullscreenState {
  active: boolean;
  toggle: () => void;
  exit: () => void;
}

/**
 * Fullscreen mode: an app-wide view toggle (desktop only). While it is on the
 * sidebar folds away (`useSidebarController` reads it beside the stored
 * state, so nothing is persisted) and each feature page shows only its focused
 * tab, through the flat view the phone layout uses (`FeatureLayoutShell`).
 * The stored layout is never touched: turning the mode off brings back the
 * panes and sidebar exactly as they were.
 */
export const useLayoutFullscreenStore = create<LayoutFullscreenState>((set) => ({
  active: false,
  toggle: () => set((s) => ({ active: !s.active })),
  exit: () => set((s) => (s.active ? { active: false } : s)),
}));
