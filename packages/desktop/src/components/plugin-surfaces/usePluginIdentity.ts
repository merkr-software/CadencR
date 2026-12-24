import { useMemo } from "react";
import type { PluginTabSummary } from "@/api/generated";
import { keepsCommandsRunning } from "@/hooks/usePluginPageProcesses";
import type { PluginIdentity } from "@/lib/plugin-tabs/broker-runtime";
import type { PluginTabOwnShortcut } from "@/shared/plugin-tab-host";

/** Identity-stable while the fields the broker uses are unchanged. */
export function usePluginIdentity(
  summary: PluginTabSummary,
  shortcuts: readonly PluginTabOwnShortcut[],
): PluginIdentity {
  const { id, name } = summary;
  const version = summary.version ?? "0.0.0";
  const networked =
    summary.network.allowed_origins.length > 0 || (summary.network.user_origins ?? []).length > 0;
  const hasCommands = summary.commands.length > 0;
  const keepsRunning = keepsCommandsRunning(summary);
  const hasBackend = summary.backend != null;
  const backendProtocol = summary.backend?.protocol;
  return useMemo(
    () => ({
      id,
      name,
      version,
      networked,
      hasCommands,
      keepsCommandsRunning: keepsRunning,
      hasBackend,
      backendProtocol,
      shortcuts: shortcuts.map((shortcut) => shortcut.id),
    }),
    [
      id,
      name,
      networked,
      version,
      hasCommands,
      keepsRunning,
      hasBackend,
      backendProtocol,
      shortcuts,
    ],
  );
}
