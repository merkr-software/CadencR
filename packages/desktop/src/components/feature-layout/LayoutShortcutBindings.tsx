import { memo, type ReactNode } from "react";

import { useListLayouts, type FeatureLayout } from "@/api/generated";
import { useGlobalShortcut } from "@/hooks/useGlobalShortcut";
import { useLayoutShortcuts } from "@/hooks/useLayoutShortcuts";
import { useApplySavedLayout } from "@/hooks/useSavedLayouts";
import { tokensToHotkeyString } from "@/lib/shortcuts/resolve";
import type { ShortcutKey } from "@/lib/shortcuts/registry";

/**
 * Binds each saved layout's user-chosen shortcut (see `lib/layout-shortcuts.ts`)
 * for one feature page. These combos are the user's own rather than registry
 * entries, so they go through the raw capture-phase engine: it fires before
 * CodeMirror or the terminal can swallow the key, and a workspace kept
 * mounted but hidden stands down (`useWorkspaceActivity`). A setting or
 * layout list that fails to load binds nothing here; the layout menu says so.
 */
export const LayoutShortcutBindings = memo(function LayoutShortcutBindings({
  featureId,
}: {
  featureId: number;
}): ReactNode {
  const layouts = useListLayouts().data;
  const { shortcuts } = useLayoutShortcuts();
  const apply = useApplySavedLayout(featureId);
  if (!layouts) return null;
  return layouts.map((layout) => {
    const keys = shortcuts[String(layout.id)];
    return keys ? (
      <LayoutShortcutBinding key={layout.id} layout={layout} keys={keys} apply={apply} />
    ) : null;
  });
});

const LayoutShortcutBinding = memo(function LayoutShortcutBinding({
  layout,
  keys,
  apply,
}: {
  layout: FeatureLayout;
  keys: ShortcutKey[];
  apply: (layout: FeatureLayout) => void;
}): ReactNode {
  useGlobalShortcut(tokensToHotkeyString(keys), (event) => {
    event.preventDefault();
    if (!event.repeat) apply(layout);
  });
  return null;
});
