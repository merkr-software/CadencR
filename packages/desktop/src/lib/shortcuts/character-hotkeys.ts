import { canonicalHotkeyKey } from "./hotkey-compat";

export interface CharacterHotkeyVariant {
  exactKeys?: string[];
  hotkey: string;
}

function isShiftToken(token: string): boolean {
  return token.trim().toLowerCase() === "shift";
}

function isSingleNonLetterCharacter(key: string): boolean {
  return key.length === 1 && !/^\p{Letter}$/u.test(key);
}

function withOptionalShift(
  modifiers: string[],
  key: string,
  exactKey: string,
): CharacterHotkeyVariant[] {
  return [
    { hotkey: [...modifiers, key].join("+"), exactKeys: [exactKey] },
    { hotkey: [...modifiers, "Shift", key].join("+"), exactKeys: [exactKey] },
  ];
}

function characterVariant(
  modifiers: string[],
  key: string,
  exactKeys: string[],
): CharacterHotkeyVariant {
  return { hotkey: [...modifiers, key].join("+"), exactKeys };
}

/**
 * Layout-robust expansion for the keyboard-shortcuts/help chord (⌘⇧? on
 * macOS). Matching is by `event.key` throughout (each variant is gated by
 * `exactKeys` on `event.key`, then confirmed by the engine matcher). The
 * trouble is that the char `event.key` reports for the `?` key varies: while a
 * Cmd/Meta modifier is held, macOS hands us the *base* (unshifted) character,
 * so the labelled `?` key arrives mangled — as `/` on QWERTY (Shift+/) and as
 * `,` on AZERTY (Shift+Comma) — instead of `?`. We therefore accept any of:
 *
 *   1. `?` — the un-mangled char; Shift optional so both `⌘?` and `⌘⇧?` fire;
 *   2. `/` — the QWERTY mangled form, Shift required;
 *   3. `,` — the AZERTY mangled form, Shift required.
 *
 * `exactKeys` keeps each variant pinned to its own char, so an unrelated
 * shifted key (e.g. QWERTY `<`, which reports `event.key === "<"`) never opens
 * the modal, and plain `⌘/` stays free for the editor's comment toggle.
 */
function questionVariants(modifiers: string[]): CharacterHotkeyVariant[] {
  const base = modifiers.filter((modifier) => !isShiftToken(modifier));
  return [
    { hotkey: [...base, "?"].join("+"), exactKeys: ["?"] },
    { hotkey: [...base, "Shift", "?"].join("+"), exactKeys: ["?"] },
    { hotkey: [...base, "Shift", "/"].join("+"), exactKeys: ["/"] },
    { hotkey: [...base, "Shift", ","].join("+"), exactKeys: [","] },
  ];
}

/**
 * The keys that type `+` on common layouts, matched by position: the engine
 * no longer falls back from `event.key` to `event.code` for an unshifted glyph.
 */
function plusVariants(modifiers: string[], hasExplicitShift: boolean): CharacterHotkeyVariant[] {
  if (hasExplicitShift) {
    return [
      characterVariant(modifiers, "[Equal]", ["+", "="]),
      characterVariant(modifiers, "[Slash]", ["+"]),
    ];
  }
  return [
    characterVariant(modifiers, "[Equal]", ["+"]),
    characterVariant([...modifiers, "Shift"], "[Equal]", ["+", "="]),
    ...withOptionalShift(modifiers, "[Slash]", "+"),
  ];
}

export function expandCharacterHotkey(input: string): CharacterHotkeyVariant[] {
  const parts = input.split("+").map((part) => part.trim());
  const last = parts.at(-1);
  if (!last) return [{ hotkey: input }];

  const key = canonicalHotkeyKey(last);
  const modifiers = parts.slice(0, -1);
  const hotkey = [...modifiers, key].join("+");
  const hasExplicitShift = modifiers.some(isShiftToken);

  if (key === "Plus") return plusVariants(modifiers, hasExplicitShift);

  if (key === "-") return [{ hotkey, exactKeys: ["-"] }];

  if (key === "?") return questionVariants(modifiers);

  if (!isSingleNonLetterCharacter(key)) return [{ hotkey }];
  if (hasExplicitShift) return [{ hotkey }];
  // ⌘⇧[ / ⌘⇧] are chords of their own (Browser and Editor tab switching), so
  // an unshifted bracket binding must not take them as an optional Shift.
  if (key === "[" || key === "]") return [{ hotkey, exactKeys: [key] }];

  return withOptionalShift(modifiers, key, key);
}
