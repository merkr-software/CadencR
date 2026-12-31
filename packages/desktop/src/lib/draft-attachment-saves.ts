/**
 * The files attached to an unsent prompt, saved by the service next to its
 * text: they outlive the app and show on every device.
 *
 * Kept apart from any component, so what was attached last is saved even when
 * its conversation is left at once.
 */
import { toast } from "@/lib/toast";
import {
  deleteDraftAttachment,
  getDraftAttachment,
  getGetFeatureSettingsQueryKey,
  listDraftAttachments,
  saveDraftAttachment,
} from "@/api/generated";
import type { ImageAttachment } from "@/hooks/useImageAttachments";
import { apiErrorCode, apiErrorMessage } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import { attachmentPreviewUrl } from "@/lib/prompt-attachments";
import { queryClient } from "@/lib/queryClient";
import { isFeatureDeleted } from "@/lib/saved-feature";

/** As for the text: a file attached then sent at once is never written. */
const SAVE_DELAY_MS = 500;

interface Changes {
  added: Map<string, ImageAttachment>;
  removed: Set<string>;
  /** Of `added`, those a failed write may have saved all the same. */
  unsure: Set<string>;
  timer?: ReturnType<typeof setTimeout>;
}

const waiting = new Map<number, Changes>();
/** The writes under way, one conversation's in order. */
const running = new Map<number, Promise<void>>();
/** The files the service was known to hold at some point: ids are never used twice. */
const seenSaved = new Map<number, Set<string>>();

function unknownError(): string {
  return translateUi("conversation.composer.usePromptDraft.unknownError", "Unknown error");
}

function changesOf(featureId: number): Changes {
  const changes: Changes = waiting.get(featureId) ?? {
    added: new Map(),
    removed: new Set(),
    unsure: new Set(),
  };
  waiting.set(featureId, changes);
  return changes;
}

function noteSaved(featureId: number, id: string): void {
  const ids = seenSaved.get(featureId) ?? new Set();
  seenSaved.set(featureId, ids.add(id));
}

export function saveAttachmentChanges(
  featureId: number,
  added: readonly ImageAttachment[],
  removedIds: readonly string[],
): void {
  if (added.length === 0 && removedIds.length === 0) return;
  const changes = changesOf(featureId);
  for (const attachment of added) {
    // Taken off then put back: the service still has it.
    if (!changes.removed.delete(attachment.id)) changes.added.set(attachment.id, attachment);
  }
  for (const id of removedIds) {
    if (!changes.added.delete(id) || changes.unsure.delete(id)) changes.removed.add(id);
  }
  clearTimeout(changes.timer);
  changes.timer = setTimeout(() => void flushAttachmentChanges(featureId), SAVE_DELAY_MS);
}

/** Write what waits; settles once everything asked so far was. */
export function flushAttachmentChanges(featureId: number): Promise<void> {
  const changes = waiting.get(featureId);
  const before = running.get(featureId) ?? Promise.resolve();
  if (!changes) return before;
  waiting.delete(featureId);
  clearTimeout(changes.timer);
  if (changes.added.size === 0 && changes.removed.size === 0) return before;
  const written = before
    .then(() => write(featureId, changes))
    .finally(() => {
      if (running.get(featureId) === written) running.delete(featureId);
    });
  running.set(featureId, written);
  return written;
}

async function write(featureId: number, { added, removed }: Changes): Promise<void> {
  const writes = [
    ...[...removed].map((id) => ({
      send: () => deleteDraftAttachment(featureId, id),
      retryLater: () => {
        const next = changesOf(featureId);
        if (!next.added.has(id)) next.removed.add(id);
      },
    })),
    ...[...added.values()].map((file) => ({
      send: async () => {
        await saveDraftAttachment(featureId, file.id, {
          file_name: file.fileName,
          mime_type: file.mimeType,
          kind: file.kind,
          data: file.base64,
        });
        noteSaved(featureId, file.id);
      },
      retryLater: () => {
        const next = changesOf(featureId);
        if (next.removed.has(file.id)) return;
        next.added.set(file.id, file);
        next.unsure.add(file.id);
      },
    })),
  ];
  for (const { send, retryLater } of writes) {
    // A deleted conversation took its files with it.
    if (isFeatureDeleted(featureId)) return;
    try {
      await send();
    } catch (error) {
      if (isFeatureDeleted(featureId)) return;
      // With the next change, or the next time the conversation opens.
      retryLater();
      reportSaveError(featureId, error);
    }
  }
  // They say whether there is something to load the next time it opens.
  await queryClient.invalidateQueries({ queryKey: getGetFeatureSettingsQueryKey(featureId) });
}

function reportSaveError(featureId: number, error: unknown): void {
  toast.error(
    translateUi(
      "conversation.composer.draftAttachments.saveFailed",
      "Could not save the draft's attachments: {{error}}",
      { error: apiErrorMessage(error, unknownError()) },
    ),
    { scope: { featureId }, id: "draft-attachments-save" },
  );
}

export function reportLoadError(featureId: number, error: unknown): void {
  toast.error(
    translateUi(
      "conversation.composer.draftAttachments.loadFailed",
      "Could not load the draft's attachments: {{error}}",
      { error: apiErrorMessage(error, unknownError()) },
    ),
    { scope: { featureId }, id: "draft-attachments-load" },
  );
}

/** What the service holds, once it has what this window still had to write. */
export async function loadSavedAttachments(
  featureId: number,
  signal: AbortSignal,
): Promise<ImageAttachment[]> {
  await flushAttachmentChanges(featureId);
  const loaded: ImageAttachment[] = [];
  // One at a time: together they can weigh hundreds of megabytes.
  for (const { id, file_name, mime_type, kind } of await listDraftAttachments(featureId, signal)) {
    const base64 = await readContent(featureId, id, signal);
    if (base64 === null) continue;
    noteSaved(featureId, id);
    const content = { base64, mimeType: mime_type, kind };
    loaded.push({ id, fileName: file_name, ...content, previewUrl: attachmentPreviewUrl(content) });
  }
  return loaded;
}

/** Null when it was taken off or sent since it was listed. */
async function readContent(
  featureId: number,
  id: string,
  signal: AbortSignal,
): Promise<string | null> {
  try {
    return (await getDraftAttachment(featureId, id, signal)).data;
  } catch (error) {
    if (apiErrorCode(error) === "NOT_FOUND") return null;
    throw error;
  }
}

/**
 * Of the files this window knows were saved, those the service no longer has:
 * sent, or taken off, from another screen of the conversation.
 */
export async function attachmentsGoneElsewhere(featureId: number): Promise<ReadonlySet<string>> {
  await flushAttachmentChanges(featureId);
  // Copied: a file saved while the list is on its way is not in it.
  const seen = [...(seenSaved.get(featureId) ?? [])];
  if (seen.length === 0) return new Set();
  const saved = new Set((await listDraftAttachments(featureId)).map((file) => file.id));
  return new Set(seen.filter((id) => !saved.has(id)));
}
