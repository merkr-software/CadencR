import {
  promptCommandMatcher,
  promptCommandPlaces,
  type IsPromptCommand,
} from "@/components/prompt-editor/prompt-command-syntax";
import type { PromptCommandPolicy } from "@/lib/prompt-command-policy";
import type { SlashCommand } from "@/lib/slash-command";
import { useWsSessionStore } from "@/stores/ws-session-store";

const byCommandList = new WeakMap<
  readonly SlashCommand[],
  { policy: PromptCommandPolicy; isCommand: IsPromptCommand }
>();
const byContent = new Map<string, IsPromptCommand>();

/**
 * One matcher per distinct set of commands: a session that lists the same ones
 * again must not parse every message on screen again.
 */
function matcherFor(
  commands: readonly SlashCommand[],
  policy: PromptCommandPolicy,
): IsPromptCommand {
  const known = byCommandList.get(commands);
  if (known?.policy === policy) return known.isCommand;
  const places = promptCommandPlaces(commands, policy);
  const content = Array.from(places).sort().join("\n");
  const isCommand = byContent.get(content) ?? promptCommandMatcher(places);
  byContent.set(content, isCommand);
  byCommandList.set(commands, { policy, isCommand });
  return isCommand;
}

/**
 * Which words of a session's prompts are commands, by the session's own list.
 * `undefined` until it is known: a prompt's opening `/name` is then taken as one.
 */
export function usePromptCommandMatcher(
  wsSessionId: string | null | undefined,
): IsPromptCommand | undefined {
  return useWsSessionStore((state) => {
    const session = wsSessionId ? state.sessions[wsSessionId] : undefined;
    return session?.slashCommands.length
      ? matcherFor(session.slashCommands, session.promptCommandPolicy)
      : undefined;
  });
}
