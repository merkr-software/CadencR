/**
 * The capture-phase matcher behind `useGlobalShortcut`, as a pure function so
 * the shortcut recorder can ask whether a combo matches the press that
 * spelled it, and whether another binding would catch that press too.
 */
import {
  matchesKeyboardEvent,
  parseHotkey,
  type HotkeyPlatform,
  type ParsedHotkeyChord,
} from "@tanstack/hotkeys";

import { expandCharacterHotkey } from "./character-hotkeys";

export type HotkeyMatcher = (event: KeyboardEvent) => boolean;

function normalizeTanStackShortcut(shortcut: string): string {
  return shortcut
    .split("+")
    .map((part) => part.trim())
    .join("+");
}

/**
 * An Alt/Option digit chord (Mod+Alt+1) matched by physical key. Option on
 * macOS and AZERTY's unshifted digit row change what the key types (`¡`, `&`)
 * but not which key it is. Chords without Alt keep the layout-aware match, so
 * ⌘⇧! on QWERTY never reads as ⌘1.
 */
function matchesAltDigitByCode(e: KeyboardEvent, parsed: ParsedHotkeyChord): boolean {
  const key = parsed.key ?? "";
  if (!parsed.alt || !/^[0-9]$/.test(key) || e.code !== `Digit${key}`) return false;
  return e.altKey && e.ctrlKey === parsed.ctrl && e.metaKey === parsed.meta;
}

/**
 * Compiles one combo, or several layout-specific alternatives, into a test
 * for keydown events. `platform` resolves `Mod`; it defaults to the one the
 * app runs on.
 */
export function compileHotkeyMatcher(
  shortcut: string | readonly string[],
  platform?: HotkeyPlatform,
): HotkeyMatcher {
  const combos: readonly string[] = typeof shortcut === "string" ? [shortcut] : shortcut;
  const variants = combos.flatMap((combo) =>
    expandCharacterHotkey(normalizeTanStackShortcut(combo)).map((variant) => ({
      ...variant,
      parsed: parseHotkey(variant.hotkey, platform),
    })),
  );
  return (e) =>
    variants.some((variant) => {
      // Keep navigation chords distinct from their Shift-modified variants.
      if (e.shiftKey !== variant.parsed.shift) return false;
      if (variant.exactKeys && !variant.exactKeys.includes(e.key)) {
        return matchesAltDigitByCode(e, variant.parsed);
      }
      return (
        matchesKeyboardEvent(e, variant.parsed, platform) ||
        matchesAltDigitByCode(e, variant.parsed)
      );
    });
}
