import { useCallback, useMemo } from "react";
import { useGetQuotaPause } from "@/api/generated";
import { useIsTouchDevice } from "@/hooks/useIsTouchDevice";
import { useSetting } from "@/hooks/useSetting";
import { useComposerContextItems } from "@/stores/composer-context-store";
import { useWsSessionStore } from "@/stores/ws-session-store";
import type { AgentPromptBarProps } from "../agent-prompt-bar-types";
import type { AgentPromptBarController } from "../useAgentPromptBarController";
import { useHasQueuedPrompt } from "./usePromptQueue";

/**
 * Workspace setting: after a turn, show the next message the agent suggests in
 * the empty composer. Each one costs a model request, so it is off until
 * turned on. The service reads it when it starts an agent.
 */
export const PROMPT_SUGGESTIONS_SETTING_KEY = "prompt_suggestions_enabled";

export function parsePromptSuggestions(value: string | null): boolean {
  return value === "true";
}

export interface PromptSuggestion {
  text: string;
  /** Puts it in the composer, unsent. */
  accept: () => void;
}

/** Nothing typed, attached, running, asked or being sent: the composer only waits. */
function isComposerAtRest(
  props: AgentPromptBarProps,
  { sending, special, state }: AgentPromptBarController,
  contextItemCount: number,
): boolean {
  return (
    state.text === "" &&
    state.attachments.attachments.length === 0 &&
    contextItemCount === 0 &&
    props.status === "idle" &&
    !props.isFirstPrompt &&
    !props.disabled &&
    !sending.sending &&
    !special.hasSpecialState
  );
}

/**
 * The agent's suggested next message, when this composer can show it. The
 * session store drops one the conversation moved past; the rest is about this
 * composer, and only hides it: emptied again, the composer shows it again.
 */
export function usePromptSuggestion(
  props: AgentPromptBarProps,
  controller: AgentPromptBarController,
): PromptSuggestion | null {
  const { wsSessionId, featureId, machineConversation } = props;
  const { editorRef, composerKey, queueTarget } = controller.state;
  const suggested = useWsSessionStore((store) =>
    wsSessionId ? (store.sessions[wsSessionId]?.promptSuggestion ?? null) : null,
  );
  const contextItemCount = useComposerContextItems(composerKey).length;
  // A leading `!` would turn the draft into a shell command.
  const candidate =
    suggested !== null &&
    !suggested.startsWith("!") &&
    isComposerAtRest(props, controller, contextItemCount);
  const setting = useSetting(PROMPT_SUGGESTIONS_SETTING_KEY, { enabled: suggested !== null });
  // Both stand above the card and ask for the user first. Unknown counts as
  // yes: a lost suggestion is better than one in the way.
  const hasQueued = useHasQueuedPrompt(queueTarget);
  const local = featureId != null && !machineConversation;
  const { data: hasPause = true } = useGetQuotaPause(featureId ?? 0, {
    query: { enabled: candidate && local, select: (pause) => pause !== null },
  });
  const text =
    candidate && parsePromptSuggestions(setting.value) && !hasQueued && !(local && hasPause)
      ? suggested
      : null;

  // Under a finger, taking the focus would open the keyboard over the reply:
  // Send is one tap away, and so is the text to edit it.
  const takesFocus = !useIsTouchDevice();
  const accept = useCallback((): void => {
    const editor = editorRef.current;
    if (text !== null && editor?.getText() === "") editor.setText(text, takesFocus);
  }, [editorRef, takesFocus, text]);
  return useMemo(() => (text === null ? null : { text, accept }), [accept, text]);
}
