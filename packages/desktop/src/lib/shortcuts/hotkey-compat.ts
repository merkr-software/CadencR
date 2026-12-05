/**
 * Hotkey semantics the app relies on that `@tanstack/hotkeys` no longer
 * provides itself since 0.33:
 *
 * - Key names were case-insensitive and aliased (`escape`, `esc`, `enter`,
 *   `up`); the engine now only knows the canonical `KeyboardEvent.key` names.
 * - `ignoreInputs` skipped only text fields, selects and contenteditable. The
 *   engine now also skips Enter/Space on buttons and navigation keys in ARIA
 *   widgets, which would silence shortcuts such as the language selector's A
 *   key while its combobox has focus.
 */

const NAMED_KEYS = [
  "Escape",
  "Enter",
  "Tab",
  "Space",
  "Backspace",
  "Delete",
  "Insert",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
];

const KEY_ALIASES: Record<string, string> = {
  ...Object.fromEntries(NAMED_KEYS.map((key) => [key.toLowerCase(), key])),
  esc: "Escape",
  return: "Enter",
  spacebar: "Space",
  del: "Delete",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
};

/** The canonical engine name for a key token (`esc` → `Escape`, `f5` → `F5`). */
export function canonicalHotkeyKey(key: string): string {
  const lower = key.toLowerCase();
  if (lower in KEY_ALIASES) return KEY_ALIASES[lower];
  if (/^f\d{1,2}$/.test(lower)) return lower.toUpperCase();
  return key;
}

function isTextEntryElement(element: EventTarget | null | undefined): boolean {
  if (element instanceof HTMLInputElement) {
    const type = element.type.toLowerCase();
    return type !== "button" && type !== "submit" && type !== "reset";
  }
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return true;
  return element instanceof HTMLElement && element.isContentEditable;
}

/** True when the key goes to a text field, a select or contenteditable content. */
export function isTypingIntoField(event: KeyboardEvent): boolean {
  if (isTextEntryElement(document.activeElement)) return true;
  const path = typeof event.composedPath === "function" ? event.composedPath() : [];
  return path.some(isTextEntryElement) || isTextEntryElement(event.target);
}
