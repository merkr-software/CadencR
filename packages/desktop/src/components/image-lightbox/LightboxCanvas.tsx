import { useUiTranslation } from "@/lib/i18n/ui";
import { ImageOffIcon, Loader2Icon } from "lucide-react";
import { useEffect, useState, type ReactElement, type RefObject } from "react";
import { cn } from "@/lib/utils";
import type { LightboxImage } from "@/stores/image-lightbox-store";
import type { LightboxZoom } from "./useLightboxZoom";

interface LightboxCanvasProps {
  image: LightboxImage;
  zoom: LightboxZoom;
  /** The zoom gestures' target. */
  surfaceRef: RefObject<HTMLDivElement | null>;
  imageRef: RefObject<HTMLImageElement | null>;
  onLoad: (event: React.SyntheticEvent<HTMLImageElement>) => void;
  /** Clicking the surface around the image dismisses, like any overlay. */
  onDismiss: () => void;
}

export function LightboxCanvas({
  image,
  zoom,
  surfaceRef,
  imageRef,
  onLoad,
  onDismiss,
}: LightboxCanvasProps): ReactElement {
  const { t } = useUiTranslation();
  // A cached payload can be evicted (and its URL revoked) while still on
  // screen; the load error is the only signal that reaches us.
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [image.src]);

  return (
    <div
      ref={surfaceRef}
      className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden px-6 pb-6"
      onClick={(event) => {
        if (event.target === event.currentTarget) onDismiss();
      }}
    >
      {image.src && !failed ? (
        <img
          ref={imageRef}
          src={image.src}
          alt={image.alt || t("conversation.stream.markdownImage.image", "image")}
          onLoad={onLoad}
          onError={() => setFailed(true)}
          onClick={zoom.onClick}
          onPointerDown={zoom.onPointerDown}
          onPointerMove={zoom.onPointerMove}
          onPointerUp={zoom.onPointerUp}
          onPointerCancel={zoom.onPointerUp}
          draggable={false}
          style={{
            transform: `translate3d(${zoom.offset.x}px, ${zoom.offset.y}px, 0) scale(${zoom.scale})`,
            // A gesture tracks the input exactly; only the discrete steps ease.
            transition: zoom.eased ? "transform 160ms var(--ease-fluid, ease-out)" : "none",
          }}
          className={cn(
            "max-h-full max-w-full rounded-sm object-contain shadow-2xl select-none",
            zoom.panning ? "cursor-grabbing" : zoom.zoomed ? "cursor-grab" : "cursor-zoom-in",
          )}
        />
      ) : image.loading ? (
        <Loader2Icon
          role="status"
          aria-label={t("conversation.stream.lightboxCanvas.loadingImage", "Loading image")}
          className="size-8 animate-spin text-white/60"
        />
      ) : (
        <UnavailableImage reason={image.error} />
      )}
    </div>
  );
}

function UnavailableImage({ reason }: { reason?: string }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div className="flex flex-col items-center justify-center gap-3 text-white/60">
      <ImageOffIcon className="size-8" aria-hidden="true" />
      <p className="max-w-sm text-center text-sm wrap-anywhere">
        {reason ||
          t(
            "conversation.stream.lightboxCanvas.thisImageIsNoLongerHeldIn",
            "This image is no longer held in memory. Reload the conversation to fetch it again.",
          )}
      </p>
    </div>
  );
}
