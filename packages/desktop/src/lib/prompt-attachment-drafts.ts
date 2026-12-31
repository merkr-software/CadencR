/**
 * Unsent prompt attachments, handed from one mount of a prompt bar to the next
 * within this window: a pasted screenshot is megabytes, not to be read again
 * each time its conversation comes back on screen. What outlives the window is
 * the service's copy (`draft-attachment-saves`), read when there is none here.
 *
 * Ownership is a hand-off, not a copy: `takeAttachmentDraft` removes the entry,
 * so a stored draft is by construction one that no mounted prompt bar is
 * showing. That is what makes revoking preview URLs on eviction safe.
 */
import type { ImageAttachment } from "@/hooks/useImageAttachments";

/**
 * Each draft can hold up to `MAX_FILES` × `MAX_SIZE_BYTES` (10 × 20 MB) of
 * base64 plus its preview blobs, so the map has to be bounded — a session that
 * touches hundreds of features would otherwise pin every image it ever saw.
 * Oldest-written drafts go first.
 */
const MAX_SCOPES = 8;

const drafts = new Map<string, ImageAttachment[]>();

/** Stable empty result: a fresh `[]` per miss would re-render every restore. */
const NO_ATTACHMENTS: ImageAttachment[] = [];

/**
 * Scope key for a prompt bar's attachment draft. Feature-scoped to match how
 * `usePromptDraft` scopes the text, so the two halves of one draft cannot end
 * up keyed differently across a session-id change (`/clear`, rewind, reconnect).
 */
export function attachmentDraftScope(featureId: number | null | undefined, fallback: string) {
  return featureId != null ? `feature:${featureId}` : fallback;
}

function releaseDraft(attachments: ImageAttachment[]): void {
  for (const attachment of attachments) {
    if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
  }
}

/** Hand a stored draft back to a prompt bar, transferring ownership to it. */
export function takeAttachmentDraft(scope: string): ImageAttachment[] {
  const stored = drafts.get(scope);
  if (!stored) return NO_ATTACHMENTS;
  drafts.delete(scope);
  return stored;
}

export function writeAttachmentDraft(scope: string, attachments: ImageAttachment[]): void {
  drafts.delete(scope);
  if (attachments.length === 0) return;
  drafts.set(scope, attachments);
  while (drafts.size > MAX_SCOPES) {
    const [oldest, evicted] = drafts.entries().next().value as [string, ImageAttachment[]];
    drafts.delete(oldest);
    releaseDraft(evicted);
  }
}

/** Test-only — production keeps drafts until the window closes. */
export function resetAttachmentDraftsForTest(): void {
  drafts.clear();
}
