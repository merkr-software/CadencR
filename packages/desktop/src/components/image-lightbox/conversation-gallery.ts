import { createContext } from "react";
import { CancelledError } from "@tanstack/react-query";
import { listConversationImages, type ConversationImage } from "@/api/generated";
import { agentImageKey } from "@/components/markdown-image-size";
import { agentImageBlobQuery } from "@/lib/agent-image-blob";
import { blobQuery, parseBlobRef } from "@/lib/blob-ref";
import { getFileName } from "@/lib/file-language";
import { translateUi } from "@/lib/i18n/ui";
import { queryClient } from "@/lib/queryClient";
import {
  openImageLightbox,
  type LightboxImage,
  type LightboxSurroundings,
} from "@/stores/image-lightbox-store";

/** The conversation whose local images a subtree can load. */
export const ConversationImagesContext = createContext<number | null>(null);

/** The database id of the message a subtree draws, once saved. */
export const MessageIdContext = createContext<number | null>(null);

/** What tells the opened images apart in the conversation's list. */
type ShownImages =
  | { kind: "posted"; src: string; alt: string }
  /** All the images attached to one prompt. */
  | { kind: "attached"; count: number };

export function imageFileName(src: string): string | undefined {
  const segment = getFileName(src.split(/[?#]/)[0]);
  if (!segment) return undefined;
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Where the opened images sit in `list`, or -1: a message not saved yet, or
 * one the list leaves out (a thought, a sub-agent's reply). A file shown
 * several times is taken in the message it was opened from, by its alt text if
 * that shows it twice, else at its latest.
 */
function locateShown(
  list: readonly ConversationImage[],
  featureId: number,
  messageId: number | null,
  shown: ShownImages,
): number {
  if (shown.kind === "attached") {
    const own = list.filter(
      (image) => image.kind === "attached" && image.message_id === messageId,
    ).length;
    if (own !== shown.count) return -1;
    return list.findIndex((image) => image.kind === "attached" && image.message_id === messageId);
  }
  const key = agentImageKey(featureId, shown.src);
  const isShown = (image: ConversationImage): boolean =>
    image.kind === "posted" && agentImageKey(featureId, image.src) === key;
  const isHere = (image: ConversationImage): boolean =>
    image.message_id === messageId && isShown(image);
  const exact = list.findIndex(
    (image) => isHere(image) && image.kind === "posted" && image.alt === shown.alt,
  );
  const here = exact === -1 ? list.findIndex(isHere) : exact;
  return here === -1 ? list.findLastIndex(isShown) : here;
}

interface ImageQuery {
  queryKey: readonly unknown[];
  queryFn: (context: { signal?: AbortSignal }) => Promise<Blob>;
  staleTime: number;
  gcTime: number;
}

/**
 * The bytes from the cache the transcript shares. A row unmounting mid-fetch
 * cancels the fetch it started, and the viewer's with it: that one starts again.
 */
async function loadImage(query: ImageQuery): Promise<Blob> {
  try {
    return await queryClient.fetchQuery(query);
  } catch (error) {
    if (!(error instanceof CancelledError)) throw error;
    return queryClient.fetchQuery(query);
  }
}

/** An attachment the service moved to its blob store. */
export function loadStoredImage(hash: string): Promise<Blob> {
  return loadImage(blobQuery(hash));
}

function lightboxImage(
  image: ConversationImage,
  featureId: number,
  position: number,
): LightboxImage {
  const id = `conversation-image:${position}`;
  if (image.kind === "posted") {
    const { src, alt } = image;
    const fileName = imageFileName(src);
    return {
      id,
      src: null,
      alt: alt || fileName || "",
      title: alt || undefined,
      fileName,
      load: () => loadImage(agentImageBlobQuery(featureId, src)),
    };
  }
  const alt = translateUi(
    "conversation.stream.userMessageImages.attachedImageLabel",
    "attached image",
  );
  const mediaType = image.media_type;
  const hash = parseBlobRef(image.data);
  if (!hash) return { id, src: `data:${mediaType};base64,${image.data}`, alt, mediaType };
  return { id, src: null, alt, mediaType, load: () => loadStoredImage(hash) };
}

async function surroundings(
  featureId: number,
  messageId: number | null,
  shown: ShownImages,
): Promise<LightboxSurroundings> {
  const list = await listConversationImages(featureId);
  const start = locateShown(list, featureId, messageId, shown);
  if (start === -1) return { before: [], after: [] };
  const end = start + (shown.kind === "attached" ? shown.count : 1);
  const images = list.map((image, position) => lightboxImage(image, featureId, position));
  return { before: images.slice(0, start), after: images.slice(end) };
}

/**
 * Opens a message's images at once, then lets the arrows run through every
 * image of the conversation, whether or not its message is loaded here.
 */
export function openConversationImages({
  featureId,
  messageId,
  shown,
  images,
  index = 0,
}: {
  featureId: number | null;
  messageId: number | null;
  shown: ShownImages;
  images: LightboxImage[];
  index?: number;
}): void {
  openImageLightbox(
    images,
    index,
    featureId === null ? undefined : () => surroundings(featureId, messageId, shown),
  );
}
