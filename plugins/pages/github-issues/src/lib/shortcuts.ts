import { useCadencr, useShortcut } from "@cadencr/tab-sdk/react";
import { shortcutLabel } from "@cadencr/tab-kit";

import { shortcuts } from "../../tab.json";

/** Those of `tab.json`, which CadencR lists with its own. */
export type PageShortcut =
  | "refresh"
  | "next-tab"
  | "previous-tab"
  | "review"
  | "ask-agent"
  | "side-by-side"
  | "open-in-github";

/**
 * Runs `press` on the keys of `id`, and gives the end of the title of the
 * button that does the same: empty when CadencR keeps these keys for itself.
 */
export function usePageShortcut(id: PageShortcut, press: () => void): string {
  const client = useCadencr();
  useShortcut(id, press);
  const keys = shortcuts.find((shortcut) => shortcut.id === id)?.keys;
  return keys && client.shortcuts.includes(id) ? ` (${shortcutLabel(keys)})` : "";
}

/** Both directions lead to the other one: there are two tabs everywhere. */
export function useOtherTab(show: () => void): void {
  useShortcut("next-tab" satisfies PageShortcut, show);
  useShortcut("previous-tab" satisfies PageShortcut, show);
}
