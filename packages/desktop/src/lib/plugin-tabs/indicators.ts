import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";

import {
  PluginIndicatorIcon,
  PluginIndicatorTone,
  usePluginIndicators,
  type PluginIndicator,
  type PluginIndicatorList,
} from "@/api/generated";
import { useSidebarSample } from "@/lib/sidebar-sample-context";

import { followIndicators } from "./indicator-list";

/**
 * What one plugin shows on one conversation (docs/CUSTOM_TABS.md §4.8): all of
 * it on its tab's button, `first`, the most important, on the sidebar row.
 */
export interface PluginIndicators {
  pluginId: string;
  name: string;
  first: PluginIndicator;
  /** `first` included. */
  all: readonly PluginIndicator[];
  updatedAt: string;
}

const NO_INDICATORS: readonly PluginIndicators[] = Object.freeze([]);

/** Every row reads the same list: it is sorted by conversation once per version. */
const byFeature = new WeakMap<PluginIndicatorList, ReadonlyMap<number, PluginIndicators[]>>();

function indicatorsByFeature(list: PluginIndicatorList): ReadonlyMap<number, PluginIndicators[]> {
  const known = byFeature.get(list);
  if (known) return known;
  const plugins = new Map(list.plugins.map((plugin) => [plugin.plugin_id, plugin]));
  const features = new Map<number, PluginIndicators[]>();
  for (const { feature_id, plugin_id, indicators, updated_at } of list.shown) {
    const plugin = plugins.get(plugin_id);
    const first = indicators[0];
    if (!plugin || !first) continue;
    const reports = features.get(feature_id) ?? [];
    reports.push({
      pluginId: plugin_id,
      name: plugin.name,
      first,
      all: indicators,
      updatedAt: updated_at,
    });
    features.set(feature_id, reports);
  }
  byFeature.set(list, features);
  return features;
}

/**
 * The plugin indicators of one conversation, the sample ones in the display
 * options preview. Kept current by `app/plugin_indicators_changed`
 * ({@link applyPluginIndicatorsEvent}); a caller renders again only when its
 * own conversation's change.
 */
export function useFeatureIndicators(
  featureId: number,
  enabled: boolean,
): readonly PluginIndicators[] {
  const sample = useSidebarSample();
  const active = enabled && sample === null;
  const { data } = usePluginIndicators({
    query: {
      enabled: active,
      staleTime: Number.POSITIVE_INFINITY,
      select: (list) => indicatorsByFeature(list).get(featureId) ?? NO_INDICATORS,
    },
  });
  if (!enabled) return NO_INDICATORS;
  // A disabled query keeps its last answer.
  return (sample ? sample.indicators.get(featureId) : data) ?? NO_INDICATORS;
}

/** Whether a conversation has plugin indicators; undefined until the list is read. */
export function useHasIndicators(featureId: number, enabled: boolean): boolean | undefined {
  const { data } = usePluginIndicators({
    query: {
      enabled,
      staleTime: Number.POSITIVE_INFINITY,
      select: (list) => indicatorsByFeature(list).has(featureId),
    },
  });
  return data;
}

const changedSchema = z.object({
  feature_id: z.number(),
  plugin_id: z.string(),
  shown: z
    .object({
      feature_id: z.number(),
      plugin_id: z.string(),
      indicators: z.array(
        z.object({
          icon: z.enum(PluginIndicatorIcon),
          text: z.string().nullable(),
          tone: z.enum(PluginIndicatorTone),
          tooltip: z.string().nullable(),
        }),
      ),
      updated_at: z.string(),
    })
    .nullable(),
});

/**
 * `app/plugin_indicators_changed`: one conversation's indicators of one plugin.
 * A bare event says that this client missed some.
 */
export function applyPluginIndicatorsEvent(
  client: QueryClient,
  payload: Record<string, unknown>,
): void {
  const event = changedSchema.safeParse(payload);
  followIndicators(client, event.success ? event.data : null);
}
