import { useEffect, useMemo, useRef } from "react";
import type { TabContext } from "@cadencr/tab-sdk/protocol";

import { usePluginTabList, type PluginTabSummary } from "@/api/generated";
import type { FeatureTabDef } from "@/components/feature-layout/types";
import {
  forgetReplacedTabs,
  setReplacedTabs,
  type ReplacedTabs,
} from "@/lib/plugin-tabs/builtin-fallback";
import { rememberFeatureProject } from "@/lib/plugin-tabs/feature-projects";
import { clearClosedTabIndicators } from "@/lib/plugin-tabs/indicator-list";
import { pluginTabInstanceId } from "@/lib/plugin-tabs/instance-id";
import { clearInstanceState } from "@/lib/plugin-tabs/runtime-store";
import {
  hasTabReplacements,
  NO_TAB_REPLACEMENTS,
  type ReplaceableTab,
} from "@/lib/plugin-tabs/tab-replacements";
import {
  isPluginTabKind,
  pluginIdOfTab,
  pluginTabKind,
  type PluginTabKind,
  type TabKind,
} from "@/stores/feature-layout-schema";
import { selectFeatureLayout, useFeatureLayoutStore } from "@/stores/feature-layout-store";
import { getPluginTabs } from "@/stores/feature-layout-tree";

import { PluginTabIcon } from "./PluginTabIcon";
import { PluginTabDetails, PluginTabSignal } from "./PluginTabSignal";
import { PluginTabView } from "./PluginTabView";
import {
  chosenReplacements,
  useReplacementsHere,
  useTabReplacementChoices,
} from "./tab-replacement";
import { usePluginTabContext, type PluginTabContextData } from "./usePluginTabContext";

export interface PluginTabDefs {
  /** Placed `plugin:<id>` tabs. */
  plugin: Partial<Record<PluginTabKind, FeatureTabDef>>;
  /** Custom tabs shown in place of built-ins (docs/CUSTOM_TABS.md §10). */
  replacements: Partial<Record<ReplaceableTab, FeatureTabDef>>;
}

const NO_DEFS: PluginTabDefs = { plugin: {}, replacements: {} };

/**
 * The project's local custom tabs (shared query with the "+" menu). Never
 * stale on its own: `app/plugin_tab_changed` and every enablement write
 * invalidate it.
 */
export function useProjectPluginTabs(projectId: number, enabled: boolean) {
  return usePluginTabList(
    { project_id: projectId },
    { query: { enabled, staleTime: Number.POSITIVE_INFINITY, select: withoutPages } },
  );
}

/**
 * Reads ahead what `usePluginTabDefs` needs, while a conversation waits for its
 * first message: its interface then opens with its custom tabs in place.
 */
export function usePluginTabsAhead(projectId: number, enabled: boolean): void {
  useTabReplacementChoices(enabled);
  useProjectPluginTabs(projectId, enabled);
}

/** A page opens from the sidebar, never in a conversation. */
function withoutPages(tabs: PluginTabSummary[]): PluginTabSummary[] {
  return tabs.some((tab) => tab.page) ? tabs.filter((tab) => !tab.page) : tabs;
}

/**
 * Plugin tabs placed in the feature's layout, joined into a string so the
 * selector result is a primitive (a fresh array per store update would
 * re-render every feature page on every layout write).
 */
export function usePlacedPluginTabsKey(featureId: number, enabled: boolean): string {
  return useFeatureLayoutStore((state) =>
    enabled ? getPluginTabs(selectFeatureLayout(featureId)(state).splitRoot).join("|") : "",
  );
}

/** A custom tab closed in a conversation forgets its `state.*` and its indicators. */
function forgetClosedTab(featureId: number, pluginId: string): void {
  clearInstanceState(pluginTabInstanceId(featureId, pluginId));
  clearClosedTabIndicators(featureId, pluginId);
}

/**
 * A custom tab closed in this feature forgets its `state.*` and its indicators
 * (they otherwise outlive guests and brokers on purpose). A move between panes keeps the
 * tab placed, so it keeps both, and so does a tab still shown in place
 * of a built-in here: it is the same instance.
 */
function useForgetClosedTabState(featureId: number, placedKey: string, replacingKey: string): void {
  const previous = useRef({ featureId, placedKey });
  const replacing = useRef(replacingKey);
  replacing.current = replacingKey;
  useEffect(() => {
    const before = previous.current;
    previous.current = { featureId, placedKey };
    if (before.featureId !== featureId || before.placedKey === "") return;
    const placed = new Set(placedKey.split("|"));
    const kept = new Set(replacing.current.split("|"));
    for (const tab of before.placedKey.split("|") as TabKind[]) {
      const pluginId = pluginIdOfTab(tab);
      if (pluginId && !placed.has(tab) && !kept.has(pluginId)) forgetClosedTab(featureId, pluginId);
    }
  }, [featureId, placedKey]);
}

function pluginTabDef(
  tab: TabKind,
  featureId: number,
  summary: PluginTabSummary,
  context: TabContext,
): FeatureTabDef {
  return {
    label: summary.label,
    iconNode: <PluginTabIcon svg={summary.icon_svg} />,
    // A replacement holds a built-in's place, which is never closed.
    closable: isPluginTabKind(tab),
    // Each follows what the tab says by itself: a new count must not render
    // the whole conversation again.
    badge: <PluginTabSignal featureId={featureId} pluginId={summary.id} />,
    details: (
      <PluginTabDetails featureId={featureId} pluginId={summary.id} level={summary.access_level} />
    ),
    content: <PluginTabView featureId={featureId} summary={summary} context={context} tab={tab} />,
  };
}

/** Built-in → custom tab as `git=vcs|…`, a primitive effect dependency. */
function replacedKey(replacements: Iterable<readonly [ReplaceableTab, PluginTabSummary]>): string {
  return [...replacements].map(([tab, summary]) => `${tab}=${summary.id}`).join("|");
}

function replacedOf(key: string): ReplacedTabs {
  return Object.fromEntries(key === "" ? [] : key.split("|").map((entry) => entry.split("=")));
}

/**
 * Records what this page replaces once it has read the setting and the
 * project's tabs (`null` before), so an action needing a built-in can bring
 * it back (`activateBuiltinFeatureTab`); forgotten when the page goes.
 */
function useRecordReplacedTabs(
  featureId: number,
  keys: { replaced: string; chosen: string } | null,
): void {
  const recorded = keys !== null;
  const replaced = keys?.replaced ?? "";
  const chosen = keys?.chosen ?? "";
  useEffect(() => {
    if (recorded) setReplacedTabs(featureId, replacedOf(replaced), replacedOf(chosen));
  }, [featureId, recorded, replaced, chosen]);
  useEffect(() => {
    if (recorded) return () => forgetReplacedTabs(featureId);
  }, [featureId, recorded]);
}

/**
 * Tab definitions for every custom tab placed in this feature's layout whose
 * plugin the project lists — valid or not, on or off: the tab body explains
 * an invalid or disabled tab, so the user can understand it and close it. A
 * placed tab whose plugin is gone has no definition and stays hidden (its
 * placement survives in the layout). Plus the custom tabs shown in place of
 * built-ins; a placed tab doing so is hidden from its own place, so one
 * conversation never runs it twice. Nothing is fetched for a feature with no
 * custom tab placed and no replacement chosen, nor derived where none shows.
 */
export function usePluginTabDefs({
  featureId,
  projectId,
  contextData,
  enabled,
}: {
  featureId: number;
  projectId: number;
  contextData: PluginTabContextData;
  enabled: boolean;
}): PluginTabDefs {
  const placedKey = usePlacedPluginTabsKey(featureId, enabled);
  const choices = useTabReplacementChoices(enabled);
  const chosen = choices !== undefined && hasTabReplacements(choices);
  const summaries = useProjectPluginTabs(projectId, placedKey !== "" || chosen).data;
  const here = useReplacementsHere(featureId, choices ?? NO_TAB_REPLACEMENTS, summaries);
  const replacingKey = [...here.values()].map(({ summary }) => summary.id).join("|");
  const settled = enabled && choices !== undefined && (!chosen || summaries !== undefined);
  const chosenKey = useMemo(
    () => replacedKey(chosenReplacements(choices ?? NO_TAB_REPLACEMENTS, summaries)),
    [choices, summaries],
  );
  useRecordReplacedTabs(
    featureId,
    settled
      ? {
          replaced: replacedKey([...here].map(([tab, { summary }]) => [tab, summary] as const)),
          chosen: chosenKey,
        }
      : null,
  );
  useForgetClosedTabState(featureId, placedKey, replacingKey);
  const needed = placedKey !== "" || here.size > 0;
  // The presence keeper needs it to tell whether these tabs may run while
  // this conversation is off screen.
  useEffect(() => {
    if (needed) rememberFeatureProject(featureId, projectId);
  }, [needed, featureId, projectId]);
  const context = usePluginTabContext(featureId, projectId, contextData, needed);
  return useMemo(() => {
    if (!needed || !summaries) return NO_DEFS;
    const defs: PluginTabDefs = { plugin: {}, replacements: {} };
    for (const tab of placedKey === "" ? [] : (placedKey.split("|") as TabKind[])) {
      const pluginId = pluginIdOfTab(tab);
      const summary = summaries.find((candidate) => candidate.id === pluginId);
      const replacing = [...here.values()].some(
        (entry) => !entry.fallback && entry.summary.id === pluginId,
      );
      if (!pluginId || !summary || replacing) continue;
      const kind = pluginTabKind(pluginId);
      defs.plugin[kind] = pluginTabDef(kind, featureId, summary, context);
    }
    for (const [tab, { summary, fallback }] of here) {
      if (fallback) continue;
      defs.replacements[tab] = pluginTabDef(tab, featureId, summary, context);
    }
    return defs;
  }, [context, featureId, here, needed, placedKey, summaries]);
}
