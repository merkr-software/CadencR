import {
  getPluginPageProcessesQueryKey,
  usePluginPageProcesses,
  type PluginPageProcess,
  type PluginTabSummary,
} from "@/api/generated";
import type { UiTranslator } from "@/lib/i18n/ui";
import { invalidateByUrlPrefix, queryClient } from "@/lib/queryClient";

type PageCommands = Pick<PluginTabSummary, "id" | "commands">;

/** Whether the page declares a command it may leave running (docs/CUSTOM_TABS.md §11.5). */
export function keepsCommandsRunning({ commands }: PageCommands): boolean {
  return commands.some((command) => command.long_running);
}

export function isLiveProcess({ state }: PluginPageProcess): boolean {
  return state !== "exited";
}

function countLive(processes: PluginPageProcess[]): number {
  return processes.filter(isLiveProcess).length;
}

/** How many of its commands are running now. Kept current by `app/page_processes_changed`. */
export function useLivePageProcessCount(page: PageCommands): number {
  const enabled = keepsCommandsRunning(page);
  const { data } = usePluginPageProcesses(page.id, {
    query: {
      enabled,
      staleTime: Number.POSITIVE_INFINITY,
      select: countLive,
    },
  });
  // A disabled query keeps its last answer.
  return enabled ? (data ?? 0) : 0;
}

/** "2 commands running in the background" */
export function pageProcessCountLabel(count: number, t: UiTranslator): string {
  return t("customPages.processes.count", {
    count,
    defaultValue_one: "{{count}} command running in the background",
    defaultValue_other: "{{count}} commands running in the background",
  });
}

/** Read again what `pluginId` runs, or what every page runs. */
export function refreshPageProcesses(pluginId: string | undefined): Promise<void> {
  return pluginId === undefined
    ? invalidateByUrlPrefix(queryClient, "/api/plugin-tabs")
    : queryClient.invalidateQueries({ queryKey: getPluginPageProcessesQueryKey(pluginId) });
}
