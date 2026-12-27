import { useState, type ReactElement, type ReactNode } from "react";
import { CopyIcon, DownloadIcon, Maximize2Icon } from "lucide-react";
import {
  copyLightboxImage,
  downloadLightboxImage,
  lightboxFileName,
} from "@/components/image-lightbox/lightbox-actions";
import type { ImageStanding } from "@/components/markdown/standalone-images";
import { MediaButton, MediaToolbar } from "@/components/media/MediaToolbar";
import { VISUAL_BLOCK_MARGIN } from "@/components/visuals/VisualStatus";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";

interface ImageFigureProps {
  standing: ImageStanding;
  /** The bytes on screen; no actions until they are there. */
  src: string | null | undefined;
  fileName?: string;
  mediaType?: string;
  onExpand: () => void;
  children: ReactNode;
}

/**
 * An image a message shows on a line of its own: the room of a drawn block,
 * and its actions in the room above it. The phone layout has none there, where
 * a tap on the image opens the viewer that holds them all.
 */
export function ImageFigure({
  standing,
  src,
  fileName,
  mediaType,
  onExpand,
  children,
}: ImageFigureProps): ReactElement {
  const { t } = useUiTranslation();
  const phone = useIsMobile();
  // Bytes that came but do not decode: a notice stands in for the image.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  return (
    <span
      data-image-figure={standing}
      onErrorCapture={() => setFailedSrc(src ?? null)}
      className={cn(
        // At least as wide as its actions, so a small image does not push them out.
        "group/media relative max-w-full min-w-20",
        standing === "block" ? "flex w-fit" : "mr-3 inline-flex align-top",
        VISUAL_BLOCK_MARGIN,
      )}
    >
      {src && src !== failedSrc && !phone && (
        <MediaToolbar>
          <MediaButton
            label={t("conversation.stream.lightboxToolbar.copyImage", "Copy image")}
            onClick={() => void copyLightboxImage(src)}
          >
            <CopyIcon />
          </MediaButton>
          <MediaButton
            label={t("conversation.stream.lightboxToolbar.saveImage", "Save image")}
            onClick={() => downloadLightboxImage(src, lightboxFileName(fileName, mediaType))}
          >
            <DownloadIcon />
          </MediaButton>
          <MediaButton
            label={t("conversation.stream.markdownImage.fullScreenLabel", "Full screen")}
            onClick={onExpand}
          >
            <Maximize2Icon />
          </MediaButton>
        </MediaToolbar>
      )}
      {children}
    </span>
  );
}
