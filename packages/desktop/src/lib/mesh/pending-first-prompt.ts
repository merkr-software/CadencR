import type { RuntimeSelection } from "@/shared/models";
import type { PromptDispatchOptions } from "@/lib/ws-envelope";
import type { AccessMode } from "@/types/access-mode";
import type { PermissionMode } from "@/types/permission-mode";

/** The composer's session modes, applied to the new conversation before its first prompt. */
export interface FirstPromptSettings {
  permissionMode: PermissionMode;
  accessMode: AccessMode;
  thinkingEffort: string | undefined;
}

/** A conversation started on another machine: its first prompt, sent once its view binds. */
export interface PendingFirstPrompt {
  text: string;
  options: PromptDispatchOptions;
  /** The provider and model picked in the composer, applied before the prompt. */
  selection: RuntimeSelection | null;
  settings: FirstPromptSettings;
}

const pending = new Map<string, PendingFirstPrompt>();

/** Hand the first prompt to the remote session (`remoteSessionId`) the view will open. */
export function stashFirstPrompt(sessionId: string, prompt: PendingFirstPrompt): void {
  pending.set(sessionId, prompt);
}

/** The session's first prompt, once: the view that sends it takes it. */
export function takeFirstPrompt(sessionId: string): PendingFirstPrompt | null {
  const prompt = pending.get(sessionId) ?? null;
  pending.delete(sessionId);
  return prompt;
}
