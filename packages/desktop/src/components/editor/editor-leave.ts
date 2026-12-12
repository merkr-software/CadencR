import {
  findHostFor,
  isTabVisible,
  selectFeatureLayout,
  useFeatureLayoutStore,
} from "@/stores/feature-layout-store";
import type { TabKind } from "@/stores/feature-layout-schema";

type LeaveGuard = (proceed: () => void) => void;

const guards = new Map<number, LeaveGuard>();

export function registerEditorLeave(layoutId: number, guard: LeaveGuard): () => void {
  guards.set(layoutId, guard);
  return () => {
    if (guards.get(layoutId) === guard) guards.delete(layoutId);
  };
}

/** A focus change between two visible split panes does not hide the editor. */
export function requestTabChange(
  layoutId: number,
  tab: TabKind,
  proceed: () => void,
  flat = false,
): void {
  const guard = guards.get(layoutId);
  if (guard && tab !== "editor") {
    const layout = selectFeatureLayout(layoutId)(useFeatureLayoutStore.getState());
    if (
      isTabVisible(layout, "editor") &&
      (flat || findHostFor(layout, "editor") === findHostFor(layout, tab))
    ) {
      guard(proceed);
      return;
    }
  }
  proceed();
}
