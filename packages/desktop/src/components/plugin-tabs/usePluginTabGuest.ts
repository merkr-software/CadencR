/** Compatibility exports: custom tabs use the shared editor/tab surface host. */
export {
  usePluginSurface as usePluginTabGuest,
  type GuestPhase,
} from "../plugin-surfaces/usePluginSurface";
