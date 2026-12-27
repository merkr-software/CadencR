import { useUiTranslation } from "@/lib/i18n/ui";
import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { ChevronLeftIcon, ChevronRightIcon, Loader2Icon } from "lucide-react";
import * as DialogPrimitive from "radix-ui/dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogOverlay, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { useSuppressBrowserView } from "@/lib/browser-suppression";
import { HAS_MAC_WINDOW_CONTROLS } from "@/lib/mac-window-controls";
import { cn } from "@/lib/utils";
import { useImageLightboxStore, type LightboxImage } from "@/stores/image-lightbox-store";
import { LightboxCanvas } from "./image-lightbox/LightboxCanvas";
import { LightboxRail } from "./image-lightbox/LightboxRail";
import { LightboxToolbar } from "./image-lightbox/LightboxToolbar";
import {
  copyLightboxImage,
  downloadLightboxImage,
  lightboxFileName,
} from "./image-lightbox/lightbox-actions";
import { useLightboxZoom, type LightboxZoom } from "./image-lightbox/useLightboxZoom";

/**
 * The app's single image viewer, mounted once beside the other root overlays.
 *
 * Built on the shared `Dialog` primitives so it inherits the focus trap, the
 * Escape handling, and — through `data-slot="dialog-overlay"` — the per-theme
 * backdrop treatment: a flat scrim on the solid themes, a blur on the frost
 * ones (`theme-frost.css`).
 *
 * It composes `DialogPortal`/`DialogOverlay` by hand rather than using
 * `DialogContent`, which carries `data-slot="dialog-content"` — the frost themes
 * give that slot its own background and `backdrop-filter`, and a full-bleed
 * viewer must not paint a panel or become a backdrop root for the image.
 */
export function ImageLightboxHost(): ReactElement {
  const open = useImageLightboxStore((s) => s.open);
  const close = useImageLightboxStore((s) => s.close);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      {open && <LightboxContent onClose={close} />}
    </Dialog>
  );
}

interface Dimensions {
  width: number;
  height: number;
}

function LightboxCaption({
  index,
  count,
  dimensions,
  expanding,
}: {
  index: number;
  count: number;
  dimensions: Dimensions | null;
  /** The conversation's other images are being listed. */
  expanding: boolean;
}) {
  const { t } = useUiTranslation();
  const position =
    count > 1
      ? t("conversation.stream.imageLightbox.of", "{{position}} of {{count}}", {
          position: index + 1,
          count,
        })
      : null;
  const size = dimensions ? `${dimensions.width} × ${dimensions.height}` : null;
  const caption = [position, size].filter(Boolean).join(" · ");
  if (!caption && !expanding) return null;
  return (
    <p className="flex items-center gap-1.5 font-mono text-[11px] text-white/55">
      {caption}
      {expanding && <Loader2Icon className="size-3 animate-spin" aria-hidden="true" />}
    </p>
  );
}

/**
 * Modal-local keys: deliberately not in the shortcut registry, which is for
 * app-wide customizable bindings.
 */
function useLightboxKeys(
  step: (delta: number) => void,
  { zoomIn, zoomOut, reset }: LightboxZoom,
): (event: React.KeyboardEvent) => void {
  return useCallback(
    (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const action = {
        ArrowLeft: () => step(-1),
        ArrowRight: () => step(1),
        "+": zoomIn,
        "=": zoomIn,
        "-": zoomOut,
        "0": reset,
      }[event.key];
      if (!action) return;
      event.preventDefault();
      action();
    },
    [reset, step, zoomIn, zoomOut],
  );
}

function LightboxContent({ onClose }: { onClose: () => void }): ReactElement | null {
  const { t } = useUiTranslation();
  // A native browser view sits above the React DOM, so it has to be hidden for
  // exactly as long as this overlay is up — same contract as `DialogContent`.
  useSuppressBrowserView();
  const images = useImageLightboxStore((s) => s.images);
  const index = useImageLightboxStore((s) => s.index);
  const setIndex = useImageLightboxStore((s) => s.setIndex);
  const step = useImageLightboxStore((s) => s.step);
  const reveal = useImageLightboxStore((s) => s.reveal);
  const expanding = useImageLightboxStore((s) => s.expanding);
  const [dimensions, setDimensions] = useState<Dimensions | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);

  const image: LightboxImage | undefined = images[index];
  const zoom = useLightboxZoom(image?.id ?? index, surfaceRef, imageRef);

  // The caption would otherwise keep the previous image's size until the new
  // one decodes — and forever if it fails.
  useEffect(() => setDimensions(null), [image?.id]);

  const handleLoad = useCallback((event: React.SyntheticEvent<HTMLImageElement>) => {
    setDimensions({
      width: event.currentTarget.naturalWidth,
      height: event.currentTarget.naturalHeight,
    });
  }, []);

  const handleKeyDown = useLightboxKeys(step, zoom);

  if (!image) return null;
  const fileName = lightboxFileName(image.fileName, image.mediaType);

  return (
    <DialogPortal>
      <DialogOverlay className="bg-black/80" />
      <DialogPrimitive.Content
        aria-describedby={undefined}
        onKeyDown={handleKeyDown}
        className="data-[state=open]:animate-in data-[state=open]:fade-in-0 fixed inset-0 z-50 flex flex-col outline-none duration-150"
      >
        <DialogTitle className="sr-only">
          {image.alt || t("conversation.stream.markdownImage.image", "image")}
        </DialogTitle>
        <header
          className={cn(
            "flex shrink-0 items-start justify-between gap-4 p-4",
            // Too narrow for both side by side: the name, then the actions.
            "phone:flex-col phone:items-end phone:gap-2 phone:p-3 phone:pt-[calc(env(safe-area-inset-top)+0.75rem)]",
            // The window's own buttons sit over this corner.
            HAS_MAC_WINDOW_CONTROLS && "pl-22",
          )}
        >
          <div className="max-w-full min-w-0 rounded-lg border phone:self-start border-white/10 bg-black/45 px-3 py-2 backdrop-blur-md">
            <p className="truncate text-sm font-medium text-white/90">{image.title ?? fileName}</p>
            <LightboxCaption
              index={index}
              count={images.length}
              dimensions={dimensions}
              expanding={expanding}
            />
          </div>
          <LightboxToolbar
            scale={zoom.scale}
            onZoomIn={zoom.zoomIn}
            onZoomOut={zoom.zoomOut}
            onReset={zoom.reset}
            onCopy={() => image.src && void copyLightboxImage(image.src)}
            onDownload={() => image.src && downloadLightboxImage(image.src, fileName)}
            onClose={onClose}
            actionsDisabled={!image.src}
          />
        </header>
        <LightboxCanvas
          image={image}
          zoom={zoom}
          surfaceRef={surfaceRef}
          imageRef={imageRef}
          onLoad={handleLoad}
          onDismiss={onClose}
        />
        <LightboxRail images={images} index={index} onSelect={setIndex} onReveal={reveal} />
        {images.length > 1 && (
          <>
            <StepButton side="left" onClick={() => step(-1)} />
            <StepButton side="right" onClick={() => step(1)} />
          </>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function StepButton({
  side,
  onClick,
}: {
  side: "left" | "right";
  onClick: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const Icon = side === "left" ? ChevronLeftIcon : ChevronRightIcon;
  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={onClick}
      aria-label={
        side === "left"
          ? t("conversation.stream.imageLightbox.previousImage", "Previous image (←)")
          : t("conversation.stream.imageLightbox.nextImage", "Next image (→)")
      }
      className={`absolute top-1/2 -translate-y-1/2 rounded-full border border-white/10 bg-black/45 text-white/75 backdrop-blur-md hover:bg-black/70 hover:text-white ${
        side === "left" ? "left-4" : "right-4"
      }`}
    >
      <Icon className="size-5" />
    </Button>
  );
}
