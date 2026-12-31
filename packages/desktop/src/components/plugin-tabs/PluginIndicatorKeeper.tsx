import { memo, useEffect, useRef } from "react";
import { toast } from "@/lib/toast";

import { usePluginIndicators, type PluginIndicatorList } from "@/api/generated";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { pluginTabsAvailable } from "@/lib/plugin-tabs/availability";
import { clearClosedTabIndicators } from "@/lib/plugin-tabs/indicator-list";
import type { TabReplacementChoices } from "@/lib/plugin-tabs/tab-replacements";
import { useFeatureLayoutStore } from "@/stores/feature-layout-store";

import { selectPlacedPluginTabs, type Placed } from "./PluginTabPresenceKeeper";
import { useTabReplacementChoices } from "./tab-replacement";

/**
 * The indicators left by plugins that no longer stand in for a built-in
 * (docs/CUSTOM_TABS.md §10): such a tab has no close button, so choosing
 * another one closes it, in every conversation where it is not also placed
 * on its own.
 */
export function indicatorsLeftBehind(
  before: TabReplacementChoices,
  now: TabReplacementChoices,
  list: PluginIndicatorList | undefined,
  placed: readonly Placed[],
): Placed[] {
  const kept = new Set(Object.values(now));
  const gone = new Set(Object.values(before).filter((pluginId) => !kept.has(pluginId)));
  if (gone.size === 0) return [];
  return (list?.shown ?? [])
    .map((shown) => ({ featureId: shown.feature_id, pluginId: shown.plugin_id }))
    .filter(
      ({ featureId, pluginId }) =>
        gone.has(pluginId) &&
        !placed.some((tab) => tab.featureId === featureId && tab.pluginId === pluginId),
    );
}

/**
 * Looks after the sidebar's plugin indicators as a whole, which every row and
 * tab button reads: says once when they cannot be read, and closes those of a
 * replacement the user took away. Renders nothing; mount it once.
 */
export const PluginIndicatorKeeper = memo(function PluginIndicatorKeeper(): null {
  const { t } = useUiTranslation();
  const { data, error } = usePluginIndicators({ query: { staleTime: Number.POSITIVE_INFINITY } });
  const choices = useTabReplacementChoices(pluginTabsAvailable());
  const previous = useRef(choices);
  const latest = useRef(data);
  latest.current = data;

  useEffect(() => {
    const before = previous.current;
    previous.current = choices;
    if (!before || !choices) return;
    const placed = selectPlacedPluginTabs(useFeatureLayoutStore.getState());
    for (const { featureId, pluginId } of indicatorsLeftBehind(
      before,
      choices,
      latest.current,
      placed,
    )) {
      clearClosedTabIndicators(featureId, pluginId);
    }
  }, [choices]);

  useEffect(() => {
    if (!error) return;
    toast.error(t("customTabs.indicator.readError", "Could not read the plugin indicators"), {
      id: "plugin-indicators",
      description: apiErrorMessage(error, t("common.unknownError", "Unknown error")),
    });
  }, [error, t]);
  return null;
});
