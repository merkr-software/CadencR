const EDITABLE_SHORTCUT_SELECTOR = [
  "input",
  "textarea",
  "select",
  "[contenteditable]:not([contenteditable='false'])",
  "[role='textbox']",
  "[role='combobox']",
  ".cm-editor",
  ".monaco-editor",
  "[data-focus-zone='editor']",
].join(",");

/** Focus-target predicates shared by app-level shortcuts. */
export function isInCodeMirrorEditor(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(".cm-editor") !== null;
}

export function isInTerminalFocusZone(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-focus-zone="terminal"]') !== null;
}

export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(EDITABLE_SHORTCUT_SELECTOR) !== null;
}

export function isEditableShortcutElement(target: EventTarget | null): boolean {
  return target instanceof Element && target.matches(EDITABLE_SHORTCUT_SELECTOR);
}

/**
 * While the phone layout's toasts are open in full, Escape folds them and does
 * nothing else: it must not also reject the plan they cover.
 */
export function toastsOwnKeyEvent(event: KeyboardEvent): boolean {
  return event.key === "Escape" && document.querySelector(".phone-toasts[data-open]") !== null;
}

export function getDeepestActiveElement(): Element | null {
  let active: Element | null = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

export function hasActiveTextSelection(): boolean {
  const selection = document.getSelection();
  return selection != null && !selection.isCollapsed;
}

const OPEN_OVERLAY_SELECTOR = [
  "[data-slot='dialog-content'][data-state='open']",
  "[data-slot='popover-content'][data-state='open']",
  "[data-slot='dropdown-menu-content'][data-state='open']",
  "[data-slot='dropdown-menu-sub-content'][data-state='open']",
  "[data-slot='context-menu-content'][data-state='open']",
  "[data-slot='context-menu-sub-content'][data-state='open']",
  "[data-slot='select-content'][data-state='open']",
  "[role='dialog'][data-state='open']",
  "[role='menu'][data-state='open']",
  "[role='listbox'][data-state='open']",
  "[role='dialog']:not([data-state]):not([aria-hidden='true'])",
  "[role='menu']:not([data-state]):not([aria-hidden='true'])",
  "[role='listbox']:not([data-state]):not([aria-hidden='true'])",
].join(",");

/**
 * Whether a dialog, a menu or a list is open, which the bare keys belong to.
 * An overlay left open in an inert subtree (a conversation workspace kept
 * mounted but hidden, a collapsed sidebar) owns no key: only reachable ones count.
 */
export function hasOpenOverlay(): boolean {
  return Array.from(document.querySelectorAll(OPEN_OVERLAY_SELECTOR)).some(
    (overlay) => overlay.closest("[inert]") === null,
  );
}
