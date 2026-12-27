import { promptCommandTriggers, type PromptCommandPolicy } from "@/lib/prompt-command-policy";
import type { SlashCommand } from "@/lib/slash-command";
import type { PromptReferenceOptions } from "./prompt-syntax";

export type IsPromptCommand = NonNullable<PromptReferenceOptions["isCommand"]>;

/** What this composer reads in a prompt beyond files and conversations. */
export interface PromptEditorSyntax {
  isCommand: IsPromptCommand;
  /** A leading `!` makes the prompt a shell command. */
  shellCommands: boolean;
}

function commandPlace(written: string, atPromptStart: boolean): string {
  return `${atPromptStart ? "start" : "inside"} ${written}`;
}

/** The commands of the `/` and `$` menus, each where its menu would offer it. */
export function promptCommandPlaces(
  commands: readonly SlashCommand[],
  policy: PromptCommandPolicy,
): ReadonlySet<string> {
  const places = new Set<string>();
  for (const trigger of promptCommandTriggers(policy)) {
    for (const { name, kind } of commands) {
      const written = `${trigger.triggerChar}${name}`;
      if (trigger.commandKindsAtPromptStart.includes(kind)) places.add(commandPlace(written, true));
      if (trigger.commandKindsMidPrompt.includes(kind)) places.add(commandPlace(written, false));
    }
  }
  return places;
}

export function promptCommandMatcher(places: ReadonlySet<string>): IsPromptCommand {
  return (name, trigger, atPromptStart) =>
    places.has(commandPlace(`${trigger}${name}`, atPromptStart));
}

export function promptEditorSyntax(
  commands: readonly SlashCommand[] | undefined,
  policy: PromptCommandPolicy,
): PromptEditorSyntax {
  return {
    isCommand: promptCommandMatcher(promptCommandPlaces(commands ?? [], policy)),
    shellCommands: policy.userShell,
  };
}
