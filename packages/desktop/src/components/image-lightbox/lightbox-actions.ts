import { translateUi } from "@/lib/i18n/ui";
import { toast } from "@/lib/toast";
import { apiErrorMessage } from "@/lib/api-errors";
import { extensionForMime } from "@/lib/prompt-attachments";

/** Extension guessed from the MIME type, for the download filename. */
function extensionFor(mediaType: string | undefined): string {
  return (mediaType && extensionForMime(mediaType)) || "png";
}

export function lightboxFileName(fileName: string | undefined, mediaType: string | undefined) {
  if (fileName) return fileName;
  return `image.${extensionFor(mediaType)}`;
}

/**
 * The image as PNG, the one type every clipboard accepts. It is read back from
 * an `<img>`: the app's CSP lets an image load a blob URL, but not `fetch`.
 */
async function toPngBlob(src: string): Promise<Blob> {
  const image = new Image();
  image.src = src;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context)
    throw new Error(
      translateUi(
        "conversation.stream.lightboxActions.canvas2DContextUnavailable",
        "Canvas 2D context unavailable",
      ),
    );
  context.drawImage(image, 0, 0);
  const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!png)
    throw new Error(
      translateUi(
        "conversation.stream.lightboxActions.couldNotEncodeTheImageAsPng",
        "Could not encode the image as PNG",
      ),
    );
  return png;
}

export async function copyLightboxImage(src: string): Promise<void> {
  try {
    // Written at once with the bytes to come: Safari only allows it in the click itself.
    await navigator.clipboard.write([new ClipboardItem({ "image/png": toPngBlob(src) })]);
    toast.success(
      translateUi(
        "conversation.stream.lightboxActions.imageCopiedToTheClipboard",
        "Image copied to the clipboard",
      ),
    );
  } catch (error) {
    toast.error(
      translateUi(
        "conversation.stream.lightboxActions.couldnTCopyTheImage",
        "Couldn't copy the image",
      ),
      {
        description: apiErrorMessage(
          error,
          translateUi(
            "conversation.stream.lightboxActions.theClipboardRejectedTheImage",
            "The clipboard rejected the image",
          ),
        ),
      },
    );
  }
}

export function downloadLightboxImage(src: string, fileName: string): void {
  try {
    const link = document.createElement("a");
    link.href = src;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } catch (error) {
    toast.error(
      translateUi(
        "conversation.stream.lightboxActions.couldnTSaveTheImage",
        "Couldn't save the image",
      ),
      {
        description: apiErrorMessage(
          error,
          translateUi(
            "conversation.stream.lightboxActions.theDownloadCouldNotBeStarted",
            "The download could not be started",
          ),
        ),
      },
    );
  }
}
