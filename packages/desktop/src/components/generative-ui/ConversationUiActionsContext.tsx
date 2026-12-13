import { createContext, useContext, type ReactNode } from "react";
import type { UiSubmission } from "@/lib/generative-ui/ui-submission";
import { isVisualArtifactCarrier } from "@/lib/visual-artifact";
import type { AgentBlockData } from "@/types/agent-block";

/**
 * What a `cadencr-ui` widget may do outside its own state, provided once per
 * conversation by `AgentSession` (modeled on `CodeBlockActionsContext`). The
 * value is identity-stable per conversation so the transcript's memoized
 * rows do not re-render while the agent streams. Outside a conversation
 * (a PR description, a file preview) there is none, and widgets only keep
 * their local state.
 */
export interface ConversationUiActions {
  /** Scope for widget state keys: the conversation's session store key. */
  scope: string | null;
  /** The conversation's working directory, once resolved: bounds `openFile`. */
  workspaceRoot: string | undefined;
  /**
   * Sends a widget's answer to the agent: a Cadencr-generated prompt the
   * transcript hides (it settles once the answer shows in the transcript,
   * where the widget locks on it), or a waiting `project_ask_ui` call's
   * result (once the service took it). Rejects when the answer is too large,
   * refused, or never confirmed.
   */
  submitForm: (submission: UiSubmission) => Promise<void>;
  /** Opens a workspace-relative file in the editor, or `null` without one. */
  openFile: ((path: string, line?: number, column?: number) => void) | null;
  /** Writes `command` to a new terminal split; `execute` adds the newline. */
  runInTerminal: ((command: string, execute: boolean) => void) | null;
}

export const ConversationUiActionsContext = createContext<ConversationUiActions | null>(null);

/**
 * The conversation's actions, or `override` when the caller supplies its own
 * (`null` included: a full-screen copy captured them, a gate answers itself).
 */
export function useConversationUiActions(
  override?: ConversationUiActions | null,
): ConversationUiActions | null {
  const context = useContext(ConversationUiActionsContext);
  return override === undefined ? context : override;
}

/**
 * Only the agent's own reply runs its `cadencr-ui` widgets' actions, and only
 * its own visuals (a fence in its reply, a visual it made) open the
 * conversation's files: a widget drafted in thinking, pasted in a user bubble,
 * written by a sub-agent (inside its tool card) or by another session (a reply
 * card) keeps its local state and answers no one.
 */
export function WidgetActionScope({
  block,
  children,
}: {
  block: AgentBlockData;
  children: ReactNode;
}): ReactNode {
  const ownsActions = block.type === "text" || isVisualArtifactCarrier(block);
  if (ownsActions && !block.parentToolUseId) return children;
  return (
    <ConversationUiActionsContext.Provider value={null}>
      {children}
    </ConversationUiActionsContext.Provider>
  );
}
