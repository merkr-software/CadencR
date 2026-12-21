import { useSetting } from "@/hooks/useSetting";

/**
 * Workspace setting: whether the root pane of a split is drawn as a card like
 * the panes beside it. Unset or `"false"` (the default): it stays the page's
 * ground, so the main tab reads apart from the split ones.
 * Mirrors `layout_root_pane_card` in the service's allowlist.
 */
export const ROOT_PANE_CARD_SETTING = "layout_root_pane_card";

/** Pass `enabled: false` where no split can show: the setting is not read. */
export function useRootPaneCard(enabled: boolean): boolean {
  return useSetting(ROOT_PANE_CARD_SETTING, { enabled }).value === "true";
}
