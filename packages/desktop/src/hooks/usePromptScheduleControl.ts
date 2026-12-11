/**
 * Builds the optional "schedule send" control for `AgentPromptBar`.
 *
 * Kept out of the bar so that file stays within its line-count budget. The hook
 * is always called (the clear-on-success callback is stable); it returns
 * `undefined` when scheduling isn't available (no handler, or no conversation to
 * schedule against). Scheduling is keyed on the conversation, so it is available
 * even before a session has spawned.
 *
 * The bar doesn't own the schedule editor — the composer does, because a
 * schedule is a conversation-level object, not a prompt-bar one. The bar only
 * hands over its text and a callback to clear itself once the schedule sticks.
 */
import { useCallback, useMemo, type MutableRefObject, type RefObject } from "react";
import type { PromptBarScheduleControl } from "@/components/PromptBarActions";
import type { PromptEditorHandle } from "@/components/prompt-editor/PromptEditor";

interface UsePromptScheduleControlParams {
  onScheduleRequest?: (prompt: string, onSaved: () => void) => void;
  featureId?: number;
  /** Whether there is schedulable text right now (drives the disabled state). */
  enabled: boolean;
  textRef: MutableRefObject<string>;
  /** Rewrites the scheduled text like a send (the skill wizard's flags); history keeps it as typed. */
  /** A promise only with Auto; it rejects after telling the user why no machine fits. */
  decorate: (text: string) => string | Promise<string>;
  editorRef: RefObject<PromptEditorHandle | null>;
  setText: (text: string) => void;
  saveDraft: (text: string | null) => void;
  addHistoryEntry: (text: string) => void;
  interactedRef: MutableRefObject<boolean>;
}

export function usePromptScheduleControl({
  onScheduleRequest,
  featureId,
  enabled,
  textRef,
  decorate,
  editorRef,
  setText,
  saveDraft,
  addHistoryEntry,
  interactedRef,
}: UsePromptScheduleControlParams): PromptBarScheduleControl | undefined {
  // Mirrors send success: clear the composer once the message is scheduled.
  const onScheduled = useCallback(() => {
    const trimmed = textRef.current.trim();
    setText("");
    editorRef.current?.clear();
    saveDraft(null);
    if (trimmed) addHistoryEntry(trimmed);
    interactedRef.current = true;
  }, [addHistoryEntry, editorRef, interactedRef, saveDraft, setText, textRef]);

  const requestSchedule = useCallback(() => {
    const trimmed = textRef.current.trim();
    if (!trimmed || !onScheduleRequest) return;
    const decorated = decorate(trimmed);
    if (typeof decorated === "string") {
      onScheduleRequest(decorated, onScheduled);
      return;
    }
    decorated.then(
      (outgoing) => onScheduleRequest(outgoing, onScheduled),
      // `decorate` already told the user why; the draft stays as typed.
      () => undefined,
    );
  }, [decorate, onScheduleRequest, onScheduled, textRef]);

  // Stable object so the prompt-bar action group can stay memoized.
  return useMemo(() => {
    if (!onScheduleRequest || !featureId) return undefined;
    return { requestSchedule, disabled: !enabled };
  }, [enabled, featureId, onScheduleRequest, requestSchedule]);
}
