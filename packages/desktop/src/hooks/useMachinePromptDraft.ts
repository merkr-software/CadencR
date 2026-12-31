import { useCallback, useEffect, useMemo, useRef } from "react";
import { z } from "zod";
import { translateUi } from "@/lib/i18n/ui";
import { readLocalJson, writeLocalJson } from "@/lib/local-json";
import { remoteRowId } from "@/lib/mesh/remote-row-ids";
import type { UsePromptDraftResult } from "./usePromptDraft";

/** A conversation running on another machine, as this device names it. */
export interface MachineConversationRef {
  nodeId: string;
  uuid: string;
}

const STORAGE_PREFIX = "cadencr:remote-draft:";
/** Typing writes at most this often; leaving the conversation writes at once. */
const SAVE_DELAY_MS = 300;

export function machineDraftStorageKey(ref: MachineConversationRef): string {
  return `${STORAGE_PREFIX}${ref.nodeId}:${ref.uuid}`;
}

/** The draft kept for `ref`, or null (an unreadable one is reported and reset). */
export function readDraft(ref: MachineConversationRef): string | null {
  const text = readLocalJson(machineDraftStorageKey(ref), z.string(), () =>
    translateUi(
      "mesh.conversation.draftUnreadable",
      "The draft of this conversation could not be read; it was reset.",
    ),
  );
  return text ? text : null;
}

/** Keep `text` as the draft of `ref` (none when empty); false when it could not be saved. */
export function writeDraft(ref: MachineConversationRef, text: string | null): boolean {
  return writeLocalJson(machineDraftStorageKey(ref), text ? text : null, () =>
    translateUi("mesh.conversation.draftNotSaved", "Couldn't save the draft on this device"),
  );
}

/**
 * The draft of a conversation running on another machine, kept on this
 * device (its machine's settings are not this device's to write), one per
 * machine and conversation. The same contract as `usePromptDraft`; the
 * conversation's row handle stands in for its feature id.
 */
export function useMachinePromptDraft(
  ref: MachineConversationRef | undefined,
): UsePromptDraftResult {
  const nodeId = ref?.nodeId;
  const uuid = ref?.uuid;
  const initialDraft = useMemo(
    () => (nodeId && uuid ? readDraft({ nodeId, uuid }) : null),
    [nodeId, uuid],
  );
  const pendingRef = useRef<{ ref: MachineConversationRef; text: string | null } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = useCallback((): void => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    const next = pendingRef.current;
    pendingRef.current = null;
    if (next) writeDraft(next.ref, next.text);
  }, []);
  // Leaving the conversation (or the page) keeps what was typed last.
  useEffect(() => flush, [flush, nodeId, uuid]);
  const saveDraft = useCallback(
    (text: string | null): void => {
      if (!nodeId || !uuid) return;
      pendingRef.current = { ref: { nodeId, uuid }, text };
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(flush, SAVE_DELAY_MS);
    },
    [flush, nodeId, uuid],
  );
  return useMemo(
    () => ({
      initialDraft,
      draftFeatureId: uuid ? remoteRowId(uuid) : null,
      hasAttachments: false,
      saveDraft,
    }),
    [initialDraft, saveDraft, uuid],
  );
}
