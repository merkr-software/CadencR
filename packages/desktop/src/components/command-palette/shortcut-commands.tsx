import { toast } from "@/lib/toast";
import { PALETTE_SHORTCUT_ICONS } from "@/components/command-palette/palette-shortcut-icons";
import {
  isPaletteShortcut,
  PALETTE_SHORTCUT_COMMANDS,
  type PaletteShortcutId,
} from "@/lib/command-palette/palette-shortcut-commands";
import type { PaletteCommand } from "@/lib/command-palette/palette-types";
import { runShortcutAction } from "@/lib/command-palette/shortcut-actions";
import { translateUi, type UiTranslator } from "@/lib/i18n/ui";
import {
  isRemoteUnavailableShortcut,
  REMOTE_UNAVAILABLE_SHORTCUTS,
  remoteUnavailableActionLabel,
} from "@/lib/mesh/remote-unavailable-actions";
import {
  notifyRemoteOnly,
  remoteOnlyReason,
  type RemoteWorkspace,
} from "@/lib/mesh/remote-workspace";
import type { ShortcutId } from "@/lib/shortcuts/registry";

/**
 * The shortcuts something can run right now, under the palette's wording.
 * Conversation commands need one open: their handlers act on it. On another
 * machine's conversation, the ones acting on this machine are left to
 * `remoteOnlyCommands`, greyed, whatever registered them.
 */
export function shortcutCommands(
  registered: readonly ShortcutId[],
  inConversation: boolean,
  remote: RemoteWorkspace | null,
  t: UiTranslator,
): PaletteCommand[] {
  return registered.filter(isPaletteShortcut).flatMap((id) => {
    if (remote && isRemoteUnavailableShortcut(id)) return [];
    const meta = PALETTE_SHORTCUT_COMMANDS[id];
    if (meta.group === "Conversation" && !inConversation) return [];
    return [shortcutCommand(id, t)];
  });
}

function shortcutCommand(id: PaletteShortcutId, t: UiTranslator): PaletteCommand {
  const meta = PALETTE_SHORTCUT_COMMANDS[id];
  return {
    id: `shortcut-${id}`,
    title: meta.title(t),
    group: meta.group,
    icon: PALETTE_SHORTCUT_ICONS[id],
    keywords: [meta.title((_key, defaultValue) => defaultValue), ...meta.keywords(t)],
    shortcutId: id,
    run: () => {
      // The handler unmounted between opening the palette and picking.
      if (!runShortcutAction(id))
        toast.error(
          translateUi("palette.shortcuts.unavailable", "{{command}} isn't available here anymore", {
            command: meta.title(translateUi).replace(/…$/, ""),
          }),
        );
    },
  };
}

/**
 * On another machine's conversation: the commands that act on this machine,
 * listed greyed with where they run instead of hidden. A pick says it once,
 * as their shortcut does.
 */
export function remoteOnlyCommands(
  remote: RemoteWorkspace | null,
  t: UiTranslator,
): PaletteCommand[] {
  if (remote === null) return [];
  const reason = remoteOnlyReason(remote.machineName);
  return REMOTE_UNAVAILABLE_SHORTCUTS.flatMap((id) =>
    isPaletteShortcut(id)
      ? [
          {
            ...shortcutCommand(id, t),
            description: reason,
            unavailableReason: reason,
            run: () => notifyRemoteOnly(remoteUnavailableActionLabel(id), remote.machineName),
          },
        ]
      : [],
  );
}
