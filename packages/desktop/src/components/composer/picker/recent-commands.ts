import { z } from "zod";
import { parseJsonSetting } from "@/lib/json-setting";
import { translateUi } from "@/lib/i18n/ui";

const STORAGE_KEY = "cadencr.composer.recent-commands.v1";
/** More than the list shows: some belong to another project or provider. */
const MAX_STORED = 20;

const recentCommandsSchema = z.array(z.string());

/**
 * The commands inserted from the picker on this client, last one first. An
 * unreadable value comes back as `error` with nothing, for the caller to report
 * and forget.
 */
export function readRecentCommands(storage: Pick<Storage, "getItem"> = localStorage): {
  names: readonly string[];
  error: string | null;
} {
  const { value, error } = parseJsonSetting(
    storage.getItem(STORAGE_KEY),
    recentCommandsSchema,
    translateUi("conversation.composer.recentCommands.expected", "a list of command names"),
  );
  return { names: value ?? [], error };
}

export function forgetRecentCommands(storage: Pick<Storage, "removeItem"> = localStorage): void {
  storage.removeItem(STORAGE_KEY);
}

export function recordRecentCommand(
  name: string,
  storage: Pick<Storage, "getItem" | "setItem"> = localStorage,
): void {
  const others = readRecentCommands(storage).names.filter((recent) => recent !== name);
  storage.setItem(STORAGE_KEY, JSON.stringify([name, ...others].slice(0, MAX_STORED)));
}
