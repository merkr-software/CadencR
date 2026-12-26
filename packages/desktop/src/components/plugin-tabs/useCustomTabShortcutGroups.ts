import { translateUi, useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { useMemo } from "react";

import type { PluginTabSummary } from "@/api/generated";
import { useOpenablePluginPages } from "@/hooks/usePluginPages";
import { pluginTabsAvailable } from "@/lib/plugin-tabs/availability";
import {
  activeShortcuts,
  appShortcutBindings,
  resolveTabShortcuts,
} from "@/lib/plugin-tabs/tab-shortcuts";
import { PLATFORM_IS_MAC } from "@/lib/shortcuts/format";
import { useShortcutOverridesStore } from "@/lib/shortcuts/overrides";

import { staticOverlayState } from "./plugin-tab-static-state";
import { useProjectPluginTabs } from "./usePluginTabDefs";

/** A cheatsheet group of the own shortcuts of one custom tab or page. */
export interface CustomTabShortcutGroup {
  /** `plugin:<tab id>`, apart from Cadencr's scope ids. */
  id: string;
  label: string;
  hint: string;
  items: { id: string; description: string; keys: string[] }[];
}

/**
 * The shortcuts of the custom tabs and pages that can open here, leaving out
 * those whose keys Cadencr takes — they never fire.
 */
export function customTabShortcutGroups(
  tabs: readonly PluginTabSummary[],
  overrides: Parameters<typeof appShortcutBindings>[0],
  isMac: boolean,
  t: UiTranslator = translateUi,
): CustomTabShortcutGroup[] {
  const app = appShortcutBindings(overrides, "tab", t);
  return tabs.flatMap((tab) => {
    if (tab.shortcuts.length === 0 || staticOverlayState(tab, true) !== null) return [];
    const items = activeShortcuts(resolveTabShortcuts(tab.shortcuts, app, isMac)).map(
      (shortcut) => ({
        id: `plugin:${tab.id}:${shortcut.id}`,
        description: shortcut.description,
        keys: shortcut.keys,
      }),
    );
    if (items.length === 0) return [];
    return [
      {
        id: `plugin:${tab.id}`,
        label: tab.name,
        hint: tab.page
          ? t("customPages.shortcuts.scopeHint", "When the {{label}} page has focus.", {
              label: tab.page.label,
            })
          : t("customTabs.shortcuts.scopeHint", "When the {{label}} tab has focus.", {
              label: tab.label,
            }),
        items,
      },
    ];
  });
}

const NO_GROUPS: CustomTabShortcutGroup[] = [];

/**
 * `customTabShortcutGroups` for the pages, which open from anywhere, and the
 * tabs of the project on screen; built only while `enabled`.
 */
export function useCustomTabShortcutGroups(
  projectId: number | null,
  enabled: boolean,
): CustomTabShortcutGroup[] {
  const { t } = useUiTranslation();
  const active = enabled && pluginTabsAvailable();
  const overrides = useShortcutOverridesStore((state) => state.overrides);
  const { data: tabs } = useProjectPluginTabs(projectId ?? 0, active && projectId !== null);
  const pages = useOpenablePluginPages();
  return useMemo(
    () =>
      active
        ? customTabShortcutGroups([...pages, ...(tabs ?? [])], overrides, PLATFORM_IS_MAC, t)
        : NO_GROUPS,
    [active, pages, tabs, overrides, t],
  );
}
