import { useCallback } from "react";

import { useUiTranslation } from "@/lib/i18n/ui";
import { findRegistryConflict, type RecordedCombo } from "@/lib/shortcuts/combo";
import { useShortcutOverridesStore } from "@/lib/shortcuts/overrides";
import type { ShortcutId } from "@/lib/shortcuts/registry";

/**
 * A `ShortcutRecorder` validator refusing a combo whose press an app shortcut
 * (under the user's overrides) would also fire on, naming that shortcut. `ignoreId` is the
 * shortcut being rebound, whose own combo is no clash.
 */
export function useRegistryConflictCheck(
  ignoreId?: ShortcutId,
): (combo: RecordedCombo) => string | null {
  const { t } = useUiTranslation();
  const overrides = useShortcutOverridesStore((s) => s.overrides);
  return useCallback(
    (combo: RecordedCombo): string | null => {
      const owner = findRegistryConflict(combo, overrides, ignoreId);
      if (!owner) return null;
      return t("shortcuts.recorder.usedByAction", "Already used by “{{action}}”.", {
        action: owner.describe(t),
      });
    },
    [ignoreId, overrides, t],
  );
}
