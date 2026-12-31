import { useCallback, useEffect, useMemo } from "react";
import { toast } from "@/lib/toast";
import { commandRows, type CommandRow } from "@/components/composer/picker/command-rows";
import {
  forgetRecentCommands,
  readRecentCommands,
  recordRecentCommand,
} from "@/components/composer/picker/recent-commands";
import type { PickerPhase } from "@/components/composer/picker/usePicker";
import { translateUi } from "@/lib/i18n/ui";
import type { SlashCommand } from "@/lib/slash-command";

interface UseSlashCommandParams {
  commands: readonly SlashCommand[] | undefined;
  /** What follows `/` or `$`; null while no command is being typed. */
  query: string | null;
  atPromptStart: boolean;
  isLoading: boolean;
  /** Why the provider's own commands could not be listed, if they could not. */
  error: string | null;
}

interface SlashCommandPicker {
  isOpen: boolean;
  phase: PickerPhase;
  items: readonly CommandRow[];
  /** Enter inserts the first row unasked. */
  preselect: boolean;
  recordUse: (name: string) => void;
}

const NO_ROWS: readonly CommandRow[] = [];
const NO_RECENT = { names: [], error: null };

function reportError(title: string, error: unknown): void {
  toast.error(title, { description: error instanceof Error ? error.message : String(error) });
}

export function useSlashCommand({
  commands,
  query,
  atPromptStart,
  isLoading,
  error,
}: UseSlashCommandParams): SlashCommandPicker {
  const isTyping = query !== null;
  // Read again on each opening: another conversation's composer may have added one.
  const recent = useMemo(() => (isTyping ? readRecentCommands() : NO_RECENT), [isTyping]);
  useEffect(() => {
    if (!recent.error) return;
    forgetRecentCommands();
    reportError(
      translateUi(
        "conversation.composer.recentCommands.reset",
        "Recent commands were unreadable and have been reset",
      ),
      recent.error,
    );
  }, [recent.error]);

  const items = useMemo(
    () =>
      query === null || !commands || isLoading
        ? NO_ROWS
        : commandRows(commands, query, recent.names),
    [commands, isLoading, query, recent.names],
  );
  const recordUse = useCallback((name: string) => {
    try {
      recordRecentCommand(name);
    } catch (cause) {
      reportError(
        translateUi(
          "conversation.composer.recentCommands.saveError",
          "Couldn't remember this command",
        ),
        cause,
      );
    }
  }, []);

  return useMemo(() => {
    const isEmpty = items.length === 0;
    // Only a prompt's first word asks for a command: a path (`/etc/hosts`), a bare
    // `/` or, further on, a price (`$50`) does not, so "no match" would be noise.
    const asksForOne = atPromptStart && query !== "" && !query?.includes("/");
    const saysNothing = isEmpty && !isLoading && !error && !asksForOne;
    return {
      isOpen: query !== null && !saysNothing,
      phase: isLoading ? "pending" : isEmpty && error ? "failed" : "ready",
      items,
      // A command is what a leading `/` means; further on, only its name says so.
      preselect: atPromptStart || items[0]?.namesCommand === true,
      recordUse,
    };
  }, [atPromptStart, error, isLoading, items, query, recordUse]);
}
