import { create } from "zustand";
import type { TabKind } from "./feature-layout-schema";

/**
 * DOM host registry for the tab content portal layer.
 *
 * Each tab pane renders an empty `<div>` and registers it under its pane id
 * (or "root" for the root strip's content area). `<TabContentRegistry>`
 * reads this map and *imperatively* moves the per-tab portal target divs
 * (`appendChild`) into the host owning each tab. The React portal target
 * itself never changes, so xterm/CodeMirror/WS sessions survive every
 * pane move intact.
 */

interface TabHostRegistry {
  hosts: Record<string, HTMLElement>;
  registerHost(key: string, el: HTMLElement): void;
  unregisterHost(key: string, expectedCurrent: HTMLElement): void;
}

export function makeTabHostKey(featureId: number, paneId: string): string {
  return `${featureId}:${paneId}`;
}

const mountListeners = new Map<number, (tab: TabKind) => void>();

export function registerTabMountListener(featureId: number, listener: (tab: TabKind) => void) {
  mountListeners.set(featureId, listener);
  return () => {
    if (mountListeners.get(featureId) === listener) mountListeners.delete(featureId);
  };
}

/** Mount a tab's content independently of its visibility. */
export function requestTabMount(featureId: number, tab: TabKind): boolean {
  const listener = mountListeners.get(featureId);
  if (!listener) return false;
  listener(tab);
  return true;
}

export function selectFeatureTabHosts(featureId: number) {
  const prefix = makeTabHostKey(featureId, "");
  return (state: TabHostRegistry): Record<string, HTMLElement> => {
    const scoped: Record<string, HTMLElement> = {};
    for (const [key, el] of Object.entries(state.hosts)) {
      if (key.startsWith(prefix)) scoped[key] = el;
    }
    return scoped;
  };
}

export const useTabHostRegistry = create<TabHostRegistry>((set) => ({
  hosts: {},
  registerHost: (key, el) =>
    set((s) => {
      if (s.hosts[key] === el) return s;
      return { hosts: { ...s.hosts, [key]: el } };
    }),
  unregisterHost: (key, expectedCurrent) =>
    set((s) => {
      if (s.hosts[key] !== expectedCurrent) return s;
      const next = { ...s.hosts };
      delete next[key];
      return { hosts: next };
    }),
}));
