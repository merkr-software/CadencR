import type { PluginSurfaceDescriptor, PluginTabBounds } from "../../../src/shared/plugin-tab-host";
import type { PluginTabGuest } from "./plugin-tab-guest";

/** What `PluginSurfaceManager` knows of one opened surface, its guest running or not. */
export interface PluginTabInstance {
  readonly instanceId: string;
  readonly pluginId: string;
  readonly surface: PluginSurfaceDescriptor;
  focused: boolean;
  guest: PluginTabGuest | null;
  /** Set by a guest crash; only `reload` brings the instance back. */
  crashDetail: string | null;
  visible: boolean;
  /** Window DIP bounds of the renderer placeholder. */
  bounds: PluginTabBounds | null;
  /** Logical clock of the last time the instance was opened or shown (LRU key). */
  lastShown: number;
}

export function newInstance(
  instanceId: string,
  pluginId: string,
  surface: PluginSurfaceDescriptor,
): PluginTabInstance {
  return {
    instanceId,
    pluginId,
    surface,
    focused: false,
    guest: null,
    crashDetail: null,
    visible: false,
    bounds: null,
    lastShown: 0,
  };
}
