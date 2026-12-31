/**
 * `AgentPromptBar` send-runner hook.
 *
 * The bar's submit handler has to await an async `onSend` (so a failed
 * pre-send step like saving worktree settings doesn't drop the user's
 * text), surface a busy state while the call is in-flight, and restore
 * the draft on rejection. Extracted into its own hook so the prompt-bar
 * file stays under the 400-line cap.
 *
 * Caller contract:
 *   - `editorRef` is the imperative handle to the prompt editor (clear,
 *     setText, focus).
 *   - `setText` is the React state setter that mirrors the editor's text.
 *   - `clearAttachments` empties the image picker.
 *   - `saveDraft(null)` is called on success to drop the persisted draft;
 *     until then `sendInFlightRef` keeps the send-time clear from wiping it.
 *     On failure the restored prompt is saved as the draft.
 *     `saveAttachments()` does the same for the files.
 *     The editor stays typeable while the send waits (a socket that is down
 *     can hold it for long): text typed meanwhile becomes the next draft on
 *     success, and follows the restored prompt on failure.
 *   - `history.addEntry(trimmed)` records the submitted prompt (no-op when
 *     `projectId` is missing).
 *   - The async call site must surface its own toast — this hook only
 *     handles the local UX (clearing/restoring text, busy flag).
 */
import { useCallback, useMemo, useState } from "react";
import type { MutableRefObject, RefObject } from "react";
import { useIsMobile } from "@/hooks/useIsMobile";
import type { ImageAttachment } from "@/hooks/useImageAttachments";
import type { PromptAttachmentPayload } from "@/types/agent-types";
import { mergedRestoredText } from "./agent-prompt-bar-handle";
import type { PromptEditorHandle } from "./prompt-editor/PromptEditor";

export type SendFn = (
  text: string,
  attachments?: PromptAttachmentPayload[],
) => void | Promise<void>;

export interface RunSendDeps {
  editorRef: RefObject<PromptEditorHandle | null>;
  setText: (text: string) => void;
  clearAttachments: (options?: { revokeObjectUrls?: boolean }) => void;
  restoreAttachments: (attachments: ImageAttachment[]) => void;
  saveDraft: (text: string | null) => void;
  /** Saves the attachments the composer holds now: the sent ones are dropped. */
  saveAttachments: () => void;
  addHistoryEntry: (text: string) => void;
  getAttachments: () => ImageAttachment[];
  /** The editor's current text, read after the send settles. */
  textRef: RefObject<string>;
  /** Flipped true on send so a late draft refetch can't re-inject sent text. */
  interactedRef: MutableRefObject<boolean>;
  /** True while `send` is pending; editor changes then skip draft persistence. */
  sendInFlightRef: MutableRefObject<boolean>;
  /**
   * Whether the editor may take the focus back once the send settles: not on
   * phones, nor in a pane the user has left meanwhile.
   */
  takesFocusRef: RefObject<boolean>;
}

export interface AgentPromptSendApi {
  /** True while a submit is awaiting `send`. Drives the spinner and blocks another send. */
  sending: boolean;
  /**
   * Run the supplied send function with the trimmed text + current images.
   * Clears the input immediately for snappy feedback; on rejection the
   * draft is restored so the user can retry without retyping.
   */
  runSend: (send: SendFn, trimmed: string) => Promise<void>;
}

export function useAgentPromptSend(deps: RunSendDeps): AgentPromptSendApi {
  const {
    editorRef,
    setText,
    clearAttachments,
    restoreAttachments,
    saveDraft,
    saveAttachments,
    addHistoryEntry,
    getAttachments,
    textRef,
    interactedRef,
    sendInFlightRef,
    takesFocusRef,
  } = deps;
  const [sending, setSending] = useState(false);
  // On phones, dismiss the on-screen keyboard when sending and keep it closed.
  const isMobile = useIsMobile();

  const runSend = useCallback(
    async (send: SendFn, trimmed: string): Promise<void> => {
      // Sending hands the input to the user, suppressing later draft restore.
      interactedRef.current = true;
      const attachments = getAttachments();
      const payloadAttachments =
        attachments.length > 0
          ? attachments.map((a) => ({
              base64: a.base64,
              fileName: a.fileName,
              kind: a.kind,
              mimeType: a.mimeType,
            }))
          : undefined;
      // Optimistically clear the visible textarea so the user sees their
      // submission "in flight". On failure we restore it below.
      sendInFlightRef.current = true;
      setText("");
      editorRef.current?.clear();
      if (isMobile) editorRef.current?.blur();
      clearAttachments({ revokeObjectUrls: false });
      setSending(true);
      try {
        await send(trimmed, payloadAttachments);
        // Success: drop the persisted draft, record history, refocus.
        attachments.forEach((attachment) => URL.revokeObjectURL(attachment.previewUrl));
        addHistoryEntry(trimmed);
        saveDraft(textRef.current.length > 0 ? textRef.current : null);
        saveAttachments();
        if (takesFocusRef.current) requestAnimationFrame(() => editorRef.current?.focus());
      } catch {
        // Restore the prompt so the user can retry without retyping, ahead of
        // anything typed while it waited. The async call site is responsible
        // for the toast (per the PushDialog pattern).
        const restored = mergedRestoredText(trimmed, textRef.current);
        setText(restored);
        editorRef.current?.setText(restored, takesFocusRef.current);
        // Edits skipped draft persistence while the send was pending: save the
        // rebuilt prompt, or what was typed meanwhile is gone after a remount.
        saveDraft(restored);
        restoreAttachments(attachments);
        if (takesFocusRef.current) requestAnimationFrame(() => editorRef.current?.focus());
      } finally {
        sendInFlightRef.current = false;
        setSending(false);
      }
    },
    [
      editorRef,
      setText,
      clearAttachments,
      restoreAttachments,
      saveDraft,
      saveAttachments,
      addHistoryEntry,
      getAttachments,
      textRef,
      interactedRef,
      sendInFlightRef,
      takesFocusRef,
      isMobile,
    ],
  );

  return useMemo(() => ({ sending, runSend }), [sending, runSend]);
}
