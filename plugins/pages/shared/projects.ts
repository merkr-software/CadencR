import { pluginPageProjects, type PluginPageProject } from "@cadencr/tab-sdk/api";

let reading: Promise<PluginPageProject[]> | null = null;

/** The user's projects. The parts of a page that ask at once share one request. */
export function readProjects(): Promise<PluginPageProject[]> {
  reading ??= pluginPageProjects().finally(() => {
    reading = null;
  });
  return reading;
}
