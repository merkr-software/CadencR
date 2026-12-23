/**
 * Recording and comparing user-chosen combos, in registry key tokens. Shared
 * by every place a user binds keys (`ShortcutRecorder`): a recorded combo
 * resolves, displays and matches exactly like a registry entry.
 *
 * The capture-phase matcher (`compileHotkeyMatcher`) is the judge throughout.
 * A press is recorded as the first spelling that matches it, so the binding
 * fires on the keyboard it was recorded on, and two combos conflict when one
 * matches a press the other answers to, however they are spelled.
 */
import type { HotkeyPlatform } from "@tanstack/hotkeys";

import { PLATFORM_IS_MAC } from "./format";
import { compileHotkeyMatcher } from "./match";
import { findOverride, type ShortcutOverride } from "./overrides";
import { SHORTCUTS, type Shortcut, type ShortcutId, type ShortcutKey } from "./registry";
import { resolveHotkeyTrigger, tokensToHotkeyString } from "./resolve";

// ---------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------

export interface RecordedCombo {
  keys: ShortcutKey[];
  /** The presses the combo answers to: the recorded one, and its Shift twin when Shift passes. */
  presses: readonly KeyboardEvent[];
  platform: HotkeyPlatform;
}

export type RecordedPress =
  /** Only modifiers are held so far. */
  | { status: "pending" }
  /** No combo spelled with this key matches it here, or Super is held off macOS. */
  | { status: "unsupported" }
  | { status: "recorded"; combo: RecordedCombo };

const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "AltGraph", "Shift", "CapsLock", "Fn"]);

/** Characters with a registry token, read from what the key typed. */
const TOKEN_BY_CHARACTER: Readonly<Record<string, ShortcutKey>> = {
  ",": "comma",
  "/": "slash",
  "-": "minus",
  "[": "lbracket",
  "]": "rbracket",
  "`": "backtick",
  "?": "question",
  "+": "plus",
  " ": "space",
};

/** Named keys, and punctuation by position for when the typed character has no token. */
const TOKEN_BY_CODE: Readonly<Record<string, ShortcutKey>> = {
  BracketLeft: "lbracket",
  BracketRight: "rbracket",
  Comma: "comma",
  Slash: "slash",
  Minus: "minus",
  Backquote: "backtick",
  Enter: "enter",
  NumpadEnter: "enter",
  Space: "space",
  Backspace: "backspace",
  Tab: "tab",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

/** Every token the press could spell, most layout-faithful first. */
function candidateTokens(event: KeyboardEvent, isMac: boolean): ShortcutKey[] {
  const candidates: (ShortcutKey | undefined)[] = [
    // The letter the layout types.
    /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() : undefined,
    // macOS Option changed the letter: the matcher reads the key cap.
    isMac && event.altKey && event.keyCode > 64 && event.keyCode < 91
      ? String.fromCharCode(event.keyCode).toLowerCase()
      : undefined,
    /^Key([A-Z])$/.exec(event.code)?.[1].toLowerCase(),
    /^[0-9]$/.test(event.key) ? event.key : undefined,
    /^(?:Digit|Numpad)([0-9])$/.exec(event.code)?.[1],
    /^F([1-9]|1[0-2])$/.test(event.key) ? event.key.toLowerCase() : undefined,
    TOKEN_BY_CHARACTER[event.key],
    TOKEN_BY_CODE[event.code],
  ];
  return [...new Set(candidates.filter((token) => token !== undefined))];
}

function modifierTokens(event: KeyboardEvent, isMac: boolean): ShortcutKey[] {
  const modifiers: ShortcutKey[] = [];
  if (isMac ? event.metaKey : event.ctrlKey) modifiers.push("mod");
  if (isMac && event.ctrlKey) modifiers.push("ctrl");
  if (event.altKey) modifiers.push("alt");
  if (event.shiftKey) modifiers.push("shift");
  return modifiers;
}

/** The same press with Shift held, when the combo's matcher lets Shift through. */
function shiftTwin(event: KeyboardEvent): KeyboardEvent {
  return new KeyboardEvent(event.type, {
    key: event.key,
    code: event.code,
    keyCode: event.keyCode,
    location: event.location,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    shiftKey: true,
  });
}

/**
 * What a keydown records: the first spelling of it (in registry tokens) that
 * the matcher fires on for that very press. Off macOS the Super key is the
 * desktop's, so a chord holding it records nothing.
 */
export function recordKeyPress(
  event: KeyboardEvent,
  isMac: boolean = PLATFORM_IS_MAC,
): RecordedPress {
  if (MODIFIER_KEYS.has(event.key)) return { status: "pending" };
  if (!isMac && event.metaKey) return { status: "unsupported" };
  const platform: HotkeyPlatform = isMac ? "mac" : "linux";
  const modifiers = modifierTokens(event, isMac);
  for (const token of candidateTokens(event, isMac)) {
    const keys = [...modifiers, token];
    const matches = compileHotkeyMatcher(tokensToHotkeyString(keys), platform);
    if (!matches(event)) continue;
    const twin = event.shiftKey ? null : shiftTwin(event);
    const presses = twin && matches(twin) ? [event, twin] : [event];
    return { status: "recorded", combo: { keys, presses, platform } };
  }
  return { status: "unsupported" };
}

/**
 * An app-wide combo must hold ⌘/Ctrl or ⌃, or Alt off macOS: a bare or
 * Shift-only key is typing, and so is macOS Option, which types `™`, `~`, `[`.
 */
export function hasActionModifier(
  keys: readonly ShortcutKey[],
  isMac: boolean = PLATFORM_IS_MAC,
): boolean {
  return keys.some((key) => key === "mod" || key === "ctrl" || (!isMac && key === "alt"));
}

// ---------------------------------------------------------------------------
// Conflicts
// ---------------------------------------------------------------------------

/** Whether a binding to `trigger` would fire on a press `combo` answers to. */
export function comboCollides(combo: RecordedCombo, trigger: string | readonly string[]): boolean {
  const matches = compileHotkeyMatcher(trigger, combo.platform);
  return combo.presses.some(matches);
}

/**
 * The app shortcut (under the user's overrides) that a press of `combo`
 * would also fire, if any. `ignoreId` leaves out the shortcut being rebound,
 * so keeping its own combo is no conflict.
 */
export function findRegistryConflict(
  combo: RecordedCombo,
  overrides: Readonly<Record<string, ShortcutOverride>> = {},
  ignoreId?: ShortcutId,
): Shortcut | undefined {
  return SHORTCUTS.find((shortcut): boolean => {
    if (shortcut.id === ignoreId) return false;
    const binding = findOverride(overrides, shortcut.id) ?? shortcut;
    return comboCollides(combo, resolveHotkeyTrigger(binding));
  });
}
