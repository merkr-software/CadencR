import { create } from "zustand";

import type { PluginSurface } from "@/components/plugin-surfaces/usePluginSurface";

interface PluginPageStore {
  /** The pages opened since the app started, still running (docs/CUSTOM_TABS.md §11.1). */
  opened: readonly string[];
  /** Where the page on screen shows; no entry for one that is hidden. */
  placeholders: Readonly<Record<string, HTMLDivElement>>;
  /** The guest of each running page. */
  surfaces: Readonly<Record<string, PluginSurface>>;
  /** The page whose settings form is open. */
  settingsOpen: string | null;
}

/**
 * Links the route of a page, which comes and goes with the navigation, to the
 * page itself, which `PluginPagesHost` keeps running at the root.
 */
export const usePluginPageStore = create<PluginPageStore>(() => ({
  opened: [],
  placeholders: {},
  surfaces: {},
  settingsOpen: null,
}));

function without<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  const { [key]: _removed, ...rest } = record;
  return rest;
}

/** Start the page, once: later calls find it running. */
export function openPluginPage(pluginId: string): void {
  usePluginPageStore.setState((state) =>
    state.opened.includes(pluginId) ? state : { opened: [...state.opened, pluginId] },
  );
}

/** The page was turned off or removed: it starts afresh the next time it is opened. */
export function closePluginPage(pluginId: string): void {
  usePluginPageStore.setState((state) => ({
    opened: state.opened.filter((id) => id !== pluginId),
    settingsOpen: state.settingsOpen === pluginId ? null : state.settingsOpen,
  }));
}

export function setPluginPagePlaceholder(pluginId: string, element: HTMLDivElement | null): void {
  usePluginPageStore.setState((state) => ({
    placeholders: element
      ? { ...state.placeholders, [pluginId]: element }
      : without(state.placeholders, pluginId),
  }));
}

export function setPluginPageSurface(pluginId: string, surface: PluginSurface | null): void {
  usePluginPageStore.setState((state) => ({
    surfaces: surface
      ? { ...state.surfaces, [pluginId]: surface }
      : without(state.surfaces, pluginId),
  }));
}

export function setPluginPageSettingsOpen(pluginId: string | null): void {
  usePluginPageStore.setState({ settingsOpen: pluginId });
}
