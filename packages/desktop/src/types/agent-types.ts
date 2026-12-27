/**
 * Agent type definitions for frontend components.
 */

import { parseBlobRef } from "@/lib/blob-ref";
import type { PromptAttachmentKind } from "@/lib/prompt-attachments";

export type AgentType = "session" | "auto_name";

/**
 * `source.type` marking an image whose payload was moved to the blob cache
 * (`lib/prompt-image-cache`). Lives here, with the rest of the envelope schema,
 * so the cache and the parser cannot drift apart on the wire format.
 */
export const PROMPT_BLOB_REF_TYPE = "cadencr_ref";

/** File payload sent with prompts to agents. */
export interface PromptAttachmentPayload {
  base64: string;
  fileName: string;
  kind: PromptAttachmentKind;
  mimeType: string;
}

export interface ParsedPromptAttachment {
  base64?: string;
  /** Set instead of `base64` once the payload was moved to `prompt-image-cache`. */
  ref?: string;
  fileName: string;
  kind: PromptAttachmentKind;
  mimeType: string;
}

export interface ParsedUserMessageImage {
  mediaType: string;
  /** Inline payload — present only while the image is still in the envelope. */
  base64?: string;
  /** Set instead of `base64` once the payload was moved to `prompt-image-cache`. */
  ref?: string;
  /**
   * Set instead of `base64` once the *backend* moved the payload to the on-disk
   * blob store. Distinct from `ref`: that one names a renderer-memory blob for
   * the current session, this one names durable bytes fetched from
   * `/api/blobs/{hash}`. Resolve it with `useBlobUrls`.
   */
  blobHash?: string;
}

interface ParsedUserMessageContent {
  text: string;
  images: ParsedUserMessageImage[];
  attachments: ParsedPromptAttachment[];
}

/**
 * One block as it actually arrives on the wire — every field optional, because
 * this is untrusted JSON: the permissive shape everyone reading an envelope must
 * narrow from, including the blob cache's rewriting walk.
 */
export interface RawUserMessageBlock {
  type?: string;
  text?: string;
  file_name?: string;
  kind?: string;
  media_type?: string;
  data?: string;
  ref?: string;
  source?: { type?: string; media_type?: string; data?: string; ref?: string };
}

export function parseUserMessageContent(content: string): ParsedUserMessageContent {
  if (!content.startsWith("[")) return { text: content, images: [], attachments: [] };

  try {
    const parsed = JSON.parse(content) as RawUserMessageBlock[];
    if (!Array.isArray(parsed)) {
      return { text: content, images: [], attachments: [] };
    }

    const text = parsed
      .filter((block) => block.type === "text" && typeof block.text === "string")
      .map((block) => block.text ?? "")
      .join("\n");
    const images = parsed.flatMap((block): ParsedUserMessageImage[] => {
      const source = block.source;
      if (block.type !== "image" || typeof source?.media_type !== "string") return [];
      // A payload lifted into `prompt-image-cache` leaves a ref behind; an
      // envelope that was never off-loaded still carries its base64 inline.
      if (source.type === PROMPT_BLOB_REF_TYPE && typeof source.ref === "string") {
        return [{ mediaType: source.media_type, ref: source.ref }];
      }
      if (typeof source.data !== "string") return [];
      // The backend rewrites large payloads in place, so `data` may hold a blob
      // reference rather than base64 — check before treating it as bytes.
      const blobHash = parseBlobRef(source.data);
      if (blobHash) return [{ mediaType: source.media_type, blobHash }];
      return [{ mediaType: source.media_type, base64: source.data }];
    });
    const attachments = parsed.flatMap((block) => {
      if (
        block.type !== "attachment" ||
        typeof block.file_name !== "string" ||
        !isPromptAttachmentKind(block.kind) ||
        typeof block.media_type !== "string"
      ) {
        return [];
      }
      return [
        {
          ...(typeof block.data === "string" ? { base64: block.data } : {}),
          ...(typeof block.ref === "string" ? { ref: block.ref } : {}),
          fileName: block.file_name,
          kind: block.kind,
          mimeType: block.media_type,
        },
      ];
    });

    return { text, images, attachments };
  } catch {
    return { text: content, images: [], attachments: [] };
  }
}

function isPromptAttachmentKind(kind: unknown): kind is PromptAttachmentKind {
  return (
    kind === "image" ||
    kind === "document" ||
    kind === "text" ||
    kind === "audio" ||
    kind === "resource"
  );
}
