import { create } from "zustand";

/**
 * Remote sessions whose first prompt this window is sending: their composer
 * holds further prompts until it is through, so nothing overtakes it or
 * runs before its settings are confirmed.
 */
export const useFirstPromptProgressStore = create<{ sending: Readonly<Record<string, true>> }>(
  () => ({ sending: {} }),
);

export function markFirstPromptSending(sessionId: string, sending: boolean): void {
  useFirstPromptProgressStore.setState((state) => {
    if (sending === sessionId in state.sending) return state;
    const next: Record<string, true> = { ...state.sending };
    if (sending) next[sessionId] = true;
    else delete next[sessionId];
    return { sending: next };
  });
}

export function useFirstPromptSending(sessionId: string): boolean {
  return useFirstPromptProgressStore((state) => sessionId in state.sending);
}
