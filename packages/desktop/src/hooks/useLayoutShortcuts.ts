import { useCallback, useMemo } from "react";

import { useSetting, useSettingWriter } from "@/hooks/useSetting";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  LAYOUT_SHORTCUTS_SETTING,
  parseLayoutShortcuts,
  withLayoutShortcut,
  type LayoutShortcuts,
} from "@/lib/layout-shortcuts";
import type { ShortcutKey } from "@/lib/shortcuts/registry";

/** Binds or unbinds one layout, merged into the value the backend holds when the write goes out. */
function layoutShortcutUpdate(layoutId: number, keys: ShortcutKey[] | null) {
  return (confirmed: string | null | undefined): string => {
    // An unreadable stored value binds nothing; writing replaces it.
    const current = parseLayoutShortcuts(confirmed).shortcuts;
    return JSON.stringify(withLayoutShortcut(current, layoutId, keys));
  };
}

export interface LayoutShortcutsState {
  shortcuts: LayoutShortcuts;
  /** Why the stored value could not be read (nothing is bound until it is rewritten), or null. */
  error: string | null;
  isLoading: boolean;
  isSaving: boolean;
  /** Resolves false after a failed write (already toasted). */
  setShortcut: (layoutId: number, keys: ShortcutKey[] | null) => Promise<boolean>;
}

/** The keyboard shortcuts bound to saved layouts (see `lib/layout-shortcuts.ts`). */
export function useLayoutShortcuts(): LayoutShortcutsState {
  const { t } = useUiTranslation();
  const setting = useSetting(LAYOUT_SHORTCUTS_SETTING);
  const parsed = useMemo(() => parseLayoutShortcuts(setting.value, t), [setting.value, t]);
  const { setValue, isLoading, isSaving } = setting;
  const setShortcut = useCallback(
    (layoutId: number, keys: ShortcutKey[] | null) =>
      setValue(layoutShortcutUpdate(layoutId, keys)),
    [setValue],
  );
  return useMemo(
    () => ({
      shortcuts: parsed.shortcuts,
      error: parsed.error,
      isLoading,
      isSaving,
      setShortcut,
    }),
    [isLoading, isSaving, parsed, setShortcut],
  );
}

/** Drops a deleted layout's shortcut, for callers that don't read the bindings. */
export function useForgetLayoutShortcut(): (layoutId: number) => Promise<boolean> {
  const { setValue } = useSettingWriter(LAYOUT_SHORTCUTS_SETTING);
  return useCallback(
    (layoutId: number) =>
      setValue((confirmed) => {
        if (!(String(layoutId) in parseLayoutShortcuts(confirmed).shortcuts)) return null;
        return layoutShortcutUpdate(layoutId, null)(confirmed);
      }),
    [setValue],
  );
}
