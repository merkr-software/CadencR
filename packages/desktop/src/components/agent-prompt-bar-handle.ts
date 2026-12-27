import {
  useImperativeHandle,
  type ForwardedRef,
  type MutableRefObject,
  type RefObject,
} from "react";
import type { ImageAttachment } from "@/hooks/useImageAttachments";
import type { PromptAttachmentPayload } from "@/types/agent-types";
import type { AgentPromptBarHandle } from "./agent-prompt-bar-types";
import { setComposerDraft } from "./agent-prompt-draft-restore";
import type { PromptEditorHandle } from "./prompt-editor/PromptEditor";

interface PromptBarHandleTarget {
  editorRef: RefObject<PromptEditorHandle | null>;
  textRef: MutableRefObject<string>;
  restoringDraftRef: MutableRefObject<boolean>;
  interactedRef: MutableRefObject<boolean>;
  setText: (text: string) => void;
  saveDraft: (text: string | null) => void;
  /** The attachments on the composer now. */
  attachments: readonly ImageAttachment[];
  restoreAttachments: (next: ImageAttachment[]) => void;
}

/** A prompt that was not sent, back on the composer: its text first, then what was typed since. */
export function mergedRestoredText(restored: string, typed: string): string {
  if (typed.trim() === "") return restored;
  if (restored.trim() === "") return typed;
  return `${restored}\n\n${typed}`;
}

function composerAttachment(payload: PromptAttachmentPayload): ImageAttachment {
  return {
    id: crypto.randomUUID(),
    fileName: payload.fileName,
    base64: payload.base64,
    mimeType: payload.mimeType,
    kind: payload.kind,
    // As a dropped file's: an image previews from its own bytes.
    previewUrl: payload.kind === "image" ? `data:${payload.mimeType};base64,${payload.base64}` : "",
  };
}

/** What the prompt bar lets its owner do imperatively (`AgentPromptBarHandle`). */
export function promptBarHandle(target: PromptBarHandleTarget): AgentPromptBarHandle {
  return {
    focusInput: () => target.editorRef.current?.focus(),
    setDraft: (value: string): void => setComposerDraft(target, value),
    restorePrompt: ({ text, attachments }): void => {
      setComposerDraft(target, mergedRestoredText(text, target.textRef.current));
      if (attachments.length > 0)
        target.restoreAttachments([...target.attachments, ...attachments.map(composerAttachment)]);
    },
  };
}

/** Expose `promptBarHandle(target)` on the prompt bar's forwarded ref. */
export function usePromptBarHandle(
  ref: ForwardedRef<AgentPromptBarHandle>,
  target: PromptBarHandleTarget,
): void {
  const {
    attachments,
    restoreAttachments,
    saveDraft,
    editorRef,
    interactedRef,
    restoringDraftRef,
    setText,
    textRef,
  } = target;
  useImperativeHandle(
    ref,
    () =>
      promptBarHandle({
        attachments,
        restoreAttachments,
        saveDraft,
        editorRef,
        interactedRef,
        restoringDraftRef,
        setText,
        textRef,
      }),
    [
      attachments,
      restoreAttachments,
      saveDraft,
      editorRef,
      interactedRef,
      restoringDraftRef,
      setText,
      textRef,
    ],
  );
}
