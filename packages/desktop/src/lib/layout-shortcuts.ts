/**
 * Keyboard shortcuts the user binds to saved layouts. Stored in the workspace
 * setting `layout_shortcuts` as a JSON object from a `feature_layouts.id` to
 * registry key tokens (`{"3":["mod","alt","1"]}`), so a binding resolves,
 * displays and matches exactly like a registry shortcut.
 */
import { z } from "zod";

import { translateUi, type UiTranslator } from "@/lib/i18n/ui";
import { parseJsonSetting } from "@/lib/json-setting";
import { comboCollides, type RecordedCombo } from "@/lib/shortcuts/combo";
import type { ShortcutKey } from "@/lib/shortcuts/registry";
import { tokensToHotkeyString } from "@/lib/shortcuts/resolve";

export const LAYOUT_SHORTCUTS_SETTING = "layout_shortcuts";

export type LayoutShortcuts = Readonly<Record<string, ShortcutKey[]>>;

const layoutShortcutsSchema = z.record(
  z.string().regex(/^\d+$/),
  z.array(z.string().min(1)).min(2).max(5),
);

export interface ParsedLayoutShortcuts {
  shortcuts: LayoutShortcuts;
  /** Why the stored value was dropped (nothing is bound then), or null. */
  error: string | null;
}

const NO_SHORTCUTS: LayoutShortcuts = Object.freeze({});

/** Reads the stored setting. An unreadable value binds nothing and says why. */
export function parseLayoutShortcuts(
  raw: string | null | undefined,
  t: UiTranslator = translateUi,
): ParsedLayoutShortcuts {
  const { value, error } = parseJsonSetting(
    raw,
    layoutShortcutsSchema,
    t(
      "workspace.tools.layoutShortcuts.invalidSetting",
      "expected each saved layout id mapped to a list of keys",
    ),
  );
  return { shortcuts: value ?? NO_SHORTCUTS, error };
}

/** The shortcuts with `layoutId` bound to `keys`, or unbound when `keys` is null. */
export function withLayoutShortcut(
  shortcuts: LayoutShortcuts,
  layoutId: number,
  keys: ShortcutKey[] | null,
): LayoutShortcuts {
  const next: Record<string, ShortcutKey[]> = { ...shortcuts };
  if (keys) next[String(layoutId)] = keys;
  else delete next[String(layoutId)];
  return next;
}

/** The other layout whose binding a press of `combo` would also fire, if any. */
export function findLayoutConflict(
  shortcuts: LayoutShortcuts,
  layoutId: number,
  combo: RecordedCombo,
): number | null {
  for (const [otherId, otherKeys] of Object.entries(shortcuts)) {
    if (Number(otherId) === layoutId) continue;
    if (comboCollides(combo, tokensToHotkeyString(otherKeys))) return Number(otherId);
  }
  return null;
}
