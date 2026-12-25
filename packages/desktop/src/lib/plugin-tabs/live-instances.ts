import { translateUi } from "@/lib/i18n/ui";
import { toastError } from "@/lib/api-errors";
import { createLeadingSettleCoalescer } from "@/lib/coalesceInvalidation";
import { invalidateByUrlPrefix, queryClient } from "@/lib/queryClient";
import type { PluginTabSummary } from "@/api/generated";
import { rereadPluginIndicators } from "./indicator-list";

/** Controls a mounted custom tab exposes to code outside its view. */
export interface LiveInstanceControls {
  pluginId: string;
  /** User-requested reload: shows the loading state until the guest is back. */
  reload: () => void;
  /** The plugin changed on disk: fresh grant + reload, keeping the current view. */
  refresh: () => void;
  /** Only its saved settings changed: tell the page, without reloading it. */
  configChanged?: () => void;
}

interface LiveInstance {
  controls: LiveInstanceControls;
  /** The build its page was loaded from; `undefined` until the list says. */
  revision: string | undefined;
}

const LIST_URL = "/api/plugin-tabs";
const liveInstances = new Map<string, LiveInstance>();

/** Every listed plugin's `revision`, from the lists on screen. */
function listedRevisions(): Map<string, string> {
  const lists = queryClient.getQueriesData<PluginTabSummary[]>({
    type: "active",
    predicate: (query) => query.queryKey[0] === LIST_URL,
  });
  return new Map(lists.flatMap(([, tabs]) => (tabs ?? []).map((tab) => [tab.id, tab.revision])));
}

export function registerLivePluginTab(
  instanceId: string,
  controls: LiveInstanceControls,
): () => void {
  const instance = { controls, revision: listedRevisions().get(controls.pluginId) };
  liveInstances.set(instanceId, instance);
  return () => {
    if (liveInstances.get(instanceId) === instance) liveInstances.delete(instanceId);
  };
}

/** Reload one mounted tab; `false` when it is not running. */
export function reloadLivePluginTab(instanceId: string): boolean {
  const instance = liveInstances.get(instanceId);
  instance?.controls.reload();
  return instance !== undefined;
}

/** Refetch every plugin-tab read: the list, one tab, its configuration, the sidebar's indicators, the plugins built here. */
export function refreshPluginTabReads(): Promise<void> {
  // They name and draw the plugins on the sidebar's rows.
  rereadPluginIndicators(queryClient);
  return invalidateByUrlPrefix(queryClient, [
    "/api/plugin-tabs",
    "/api/marketplace/tabs",
    // What each part of a plugin being built still needs.
    "/api/plugin-bundles",
  ]);
}

/**
 * `app/plugin_tab_changed` events emitted while the socket was down are lost:
 * read the plugins again, reload the live pages whose build changed meanwhile,
 * and have the others read their settings again.
 */
export async function resyncLivePluginTabs(): Promise<void> {
  await refreshPluginTabReads();
  const listed = listedRevisions();
  for (const instance of liveInstances.values()) {
    const revision = listed.get(instance.controls.pluginId);
    if (revision === undefined) continue;
    const changed = instance.revision !== undefined && instance.revision !== revision;
    instance.revision = revision;
    if (changed) instance.controls.refresh();
    else instance.controls.configChanged?.();
  }
}

/** What was just reloaded runs the build the lists now name. */
function noteReloaded(instances: LiveInstance[]): void {
  const listed = listedRevisions();
  for (const instance of instances) {
    instance.revision = listed.get(instance.controls.pluginId) ?? instance.revision;
  }
}

/** `refreshPluginTabReads` for a user's "Reload": a failure is a toast. */
export function refreshPluginTabsOrToast(): Promise<void> {
  return refreshPluginTabReads().catch((error: unknown) =>
    toastError(error, translateUi("customTabs.refreshError", "Could not refresh the custom tabs")),
  );
}

/** Plugins changed since the last flush; `null` = any plugin (a lagged subscriber). */
let changedPlugins: Set<string> | null = new Set();
/** Plugins whose saved settings alone changed since the last flush. */
let reconfiguredPlugins = new Set<string>();

function flushPluginTabChanges(): void {
  const changed = changedPlugins;
  const reconfigured = reconfiguredPlugins;
  changedPlugins = new Set();
  reconfiguredPlugins = new Set();
  const reloaded: LiveInstance[] = [];
  void refreshPluginTabReads().then(() => noteReloaded(reloaded));
  for (const instance of liveInstances.values()) {
    const { controls } = instance;
    if (changed === null || changed.has(controls.pluginId)) {
      controls.refresh();
      reloaded.push(instance);
    } else if (reconfigured.has(controls.pluginId)) controls.configChanged?.();
  }
}

/**
 * A `vite build --watch` rewrites `dist/` over more than the service's 250 ms
 * per-tab debounce, and several plugins can change together: run the first
 * event at once, then fold a burst into one trailing refetch + reload.
 */
const pluginTabChangeCoalescer = createLeadingSettleCoalescer(flushPluginTabChanges, 300);

/**
 * `app/plugin_tab_changed` (the service's watcher saw `tab.json`, `icon.svg`
 * or `dist/` change): refetch the tab reads — validity, label, icon and
 * enablement may have moved — and reload the live instances of that plugin.
 * An empty payload (a lagged subscriber) means "anything may have changed".
 * `configuration: true` means only the settings a user saved for a page: it
 * reads them again and keeps running.
 */
export function handlePluginTabChanged(payload: Record<string, unknown>): void {
  const pluginId = typeof payload.plugin_id === "string" ? payload.plugin_id : null;
  if (pluginId === null) changedPlugins = null;
  else if (payload.configuration === true) reconfiguredPlugins.add(pluginId);
  else changedPlugins?.add(pluginId);
  pluginTabChangeCoalescer.trigger();
}
