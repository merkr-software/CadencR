import { useCallback, useMemo } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { SlashCommandPopover } from "@/components/SlashCommandPopover";
import { commandRowId, type CommandRow } from "@/components/composer/picker/command-rows";
import { usePicker } from "@/components/composer/picker/usePicker";
import { usePickerTrigger } from "@/components/composer/picker/usePickerTrigger";
import { useSlashCommand } from "@/hooks/useSlashCommand";
import { useProjectMcpEnabled, useWorkspaceMcpEnabled } from "@/lib/mcp-settings";
import type { PromptCommandTriggerChar } from "@/lib/prompt-command-policy";
import { isSlashCommandDisabled, type SlashCommand } from "@/lib/slash-command";
import { AnchoredPopover, replaceTriggerWithReference } from "./trigger-utils";

interface SlashCommandPluginProps {
  commands: SlashCommand[] | undefined;
  isLoading?: boolean;
  /** Why the provider's own commands could not be listed, if they could not. */
  error?: string | null;
  commandKindsAtPromptStart: readonly SlashCommand["kind"][];
  commandKindsMidPrompt: readonly SlashCommand["kind"][];
  triggerChar: PromptCommandTriggerChar;
}

export function SlashCommandPlugin({
  commands,
  isLoading = false,
  error = null,
  commandKindsAtPromptStart,
  commandKindsMidPrompt,
  triggerChar,
}: SlashCommandPluginProps) {
  const [editor] = useLexicalComposerContext();
  const trigger = usePickerTrigger(editor, triggerChar, commandKindsMidPrompt.length > 0);
  const query = trigger.trigger?.query ?? null;
  const atPromptStart = trigger.trigger?.atPromptStart ?? true;
  const allowedKinds = atPromptStart ? commandKindsAtPromptStart : commandKindsMidPrompt;
  const allowed = useMemo(
    () => commands?.filter((command) => allowedKinds.includes(command.kind)),
    [allowedKinds, commands],
  );
  // Cadencr virtual skills call both the project MCP (spawn/link/gates) and
  // the workspace MCP (session graph, project listing) tools, so both must be
  // on. When either is off the skills are listed with the reason, not hidden.
  const { enabled: projectMcpEnabled } = useProjectMcpEnabled();
  const { enabled: workspaceMcpEnabled } = useWorkspaceMcpEnabled();
  const cadencrEnabled = projectMcpEnabled && workspaceMcpEnabled;
  const isDisabled = useCallback(
    (row: CommandRow) => isSlashCommandDisabled(row.command, cadencrEnabled),
    [cadencrEnabled],
  );
  const slash = useSlashCommand({ commands: allowed, query, atPromptStart, isLoading, error });
  const { dismiss } = trigger;
  const { recordUse } = slash;
  const handlePick = useCallback(
    ({ command: { name } }: CommandRow) => {
      const reference = { kind: "command", name, trigger: triggerChar } as const;
      replaceTriggerWithReference(editor, triggerChar, reference, dismiss);
      recordUse(name);
    },
    [dismiss, editor, recordUse, triggerChar],
  );
  const { anchor, listId, selectedIndex } = usePicker({
    editor,
    trigger,
    isOpen: slash.isOpen,
    phase: slash.phase,
    items: slash.items,
    itemId: commandRowId,
    preselect: slash.preselect,
    isDisabled,
    onPick: handlePick,
  });

  if (!anchor) return null;
  return (
    <AnchoredPopover anchor={anchor}>
      <SlashCommandPopover
        listId={listId}
        query={query ?? ""}
        items={slash.items}
        selectedIndex={selectedIndex}
        onSelect={handlePick}
        isLoading={isLoading}
        error={error}
        triggerChar={triggerChar}
        cadencrDisabled={!cadencrEnabled}
        maxHeight={anchor.maxHeight}
      />
    </AnchoredPopover>
  );
}
