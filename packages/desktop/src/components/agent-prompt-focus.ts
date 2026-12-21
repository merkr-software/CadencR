import { wasTabbedTo } from "@/lib/focus-navigation";
import { isEditableShortcutElement } from "@/lib/shortcuts/dom-targets";

const INTERACTIVE_SELECTOR = [
  "button",
  "a",
  "input",
  "textarea",
  "select",
  "label",
  "summary",
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="textbox"]',
  '[role="combobox"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="slider"]',
  '[data-slot="slider"]',
].join(", ");

/** Whether a click there belongs to a control, not to the surface around it. */
export function isInteractiveTarget(target: Element): boolean {
  return target.closest(INTERACTIVE_SELECTOR) !== null;
}

export function shouldFocusPromptFromSurfaceClick(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  return !isInteractiveTarget(target);
}

/** Tab does not move the focus from here: the prompt gives it to the shortcut, a menu ignores it. */
const SHORTCUT_OWNS_TAB_SELECTOR = '[data-prompt-editor-anchor], [role="menu"]';

/**
 * Whether a composer shortcut bound to Tab (Shift+Tab by default) must leave
 * the key to the browser: the user tabbed to a control, so Shift+Tab walks back
 * (a stray Tab out of the prompt returns to it), or types in a field other than
 * the prompt. A control focused by a click, or a region around the composer,
 * does not hold the shortcut back.
 */
export function tabMovesFocus(event: KeyboardEvent, composer: Element | null): boolean {
  if (event.key !== "Tab" || event.ctrlKey || event.altKey || event.metaKey) return false;
  const active = document.activeElement;
  if (!active || active.contains(composer) || active.closest(SHORTCUT_OWNS_TAB_SELECTOR)) {
    return false;
  }
  // A picker's button may carry the combobox role: it takes no text.
  const isField = !(active instanceof HTMLButtonElement) && isEditableShortcutElement(active);
  return isField || wasTabbedTo(active);
}
