import type { KeyboardEvent } from "react";

/**
 * Whether a key closes the focused tab: Delete, or the key a Mac keyboard has in
 * its place, which sends Backspace. A held key closes one tab, not the row.
 */
export function isCloseKey(event: KeyboardEvent): boolean {
  if (event.key !== "Delete" && event.key !== "Backspace") return false;
  return !event.repeat && !hasModifier(event);
}

/** A combination belongs to the app's shortcuts, not to the tab that has the focus. */
export function hasModifier(event: KeyboardEvent): boolean {
  return event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;
}
