import { hashKey, type QueryClient } from "@tanstack/react-query";

import {
  getPluginIndicatorsQueryKey,
  pluginTabCloseIndicators,
  type PluginIndicatorList,
} from "@/api/generated";
import { toastError } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";

/** One conversation's indicators of one plugin, as the service announces them. */
export interface IndicatorsChanged {
  feature_id: number;
  plugin_id: string;
  shown: PluginIndicatorList["shown"][number] | null;
}

/**
 * What was heard while the list is being read, oldest first; `null` where
 * events may have been missed.
 */
const heardMeanwhile = new WeakMap<QueryClient, (IndicatorsChanged | null)[]>();

/** Read the list again: events were lost, or what names the plugins changed. */
export function rereadPluginIndicators(client: QueryClient): void {
  followIndicators(client, null);
}

/** Keep the list current with one event; `null` where some were missed. */
export function followIndicators(client: QueryClient, event: IndicatorsChanged | null): void {
  const waiting = heardMeanwhile.get(client);
  if (waiting) {
    waiting.push(event);
    return;
  }
  const query = client.getQueryState(getPluginIndicatorsQueryKey());
  if (query && query.fetchStatus !== "idle") holdUntilRead(client, [event]);
  else settle(client, [event]);
}

/**
 * The answer on its way may have been written before these events: they go over
 * it. Reading again at each event instead would never end with a plugin that
 * reports often.
 */
function holdUntilRead(client: QueryClient, events: (IndicatorsChanged | null)[]): void {
  heardMeanwhile.set(client, events);
  const queryHash = hashKey(getPluginIndicatorsQueryKey());
  const stop = client.getQueryCache().subscribe(({ type, query }) => {
    if (query.queryHash !== queryHash) return;
    if (type !== "removed" && query.state.fetchStatus !== "idle") return;
    stop();
    heardMeanwhile.delete(client);
    if (type !== "removed") settle(client, events);
  });
}

/**
 * Put `events` on the list, or read it again, once, when they do not say
 * enough: that answer will hold all of them.
 */
function settle(client: QueryClient, events: (IndicatorsChanged | null)[]): void {
  if (events.every((event) => event !== null && patch(client, event))) return;
  void client.invalidateQueries({ queryKey: getPluginIndicatorsQueryKey() });
}

/**
 * `false` when the list cannot take the event: it is not read, it is already
 * out of date, which one patch would pass off as current, or it does not name
 * the plugin yet.
 */
function patch(client: QueryClient, { feature_id, plugin_id, shown }: IndicatorsChanged): boolean {
  const queryKey = getPluginIndicatorsQueryKey();
  const query = client.getQueryState<PluginIndicatorList>(queryKey);
  const list = query?.data;
  if (!list || query.isInvalidated) return false;
  const named = list.plugins.some((plugin) => plugin.plugin_id === plugin_id);
  if (shown !== null && !named) return false;
  const others = list.shown.filter(
    (other) => other.feature_id !== feature_id || other.plugin_id !== plugin_id,
  );
  client.setQueryData<PluginIndicatorList>(queryKey, {
    ...list,
    shown: shown === null ? others : inOrder([...others, shown]),
  });
  return true;
}

/** The service's order, so a plugin keeps its place on the row whatever changed last. */
function inOrder(shown: PluginIndicatorList["shown"]): PluginIndicatorList["shown"] {
  return shown.sort(
    (a, b) =>
      a.feature_id - b.feature_id ||
      (a.plugin_id < b.plugin_id ? -1 : Number(a.plugin_id > b.plugin_id)),
  );
}

/** The tab left the conversation: the service drops what it showed there. */
export function clearClosedTabIndicators(featureId: number, pluginId: string): void {
  pluginTabCloseIndicators(pluginId, featureId).catch((error: unknown) =>
    toastError(
      error,
      translateUi(
        "customTabs.indicator.clearError",
        "The tab was closed, but its indicators could not be removed from the sidebar",
      ),
    ),
  );
}
