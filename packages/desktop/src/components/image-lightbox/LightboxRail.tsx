import { useUiTranslation } from "@/lib/i18n/ui";
import { ImageOffIcon, Loader2Icon } from "lucide-react";
import { memo, useEffect, useRef, type ReactElement } from "react";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { cn } from "@/lib/utils";
import type { LightboxImage } from "@/stores/image-lightbox-store";

/** A thumbnail (`size-12`) with half the gap on each side (`px-1`). */
const SLOT_WIDTH = 56;

interface LightboxRailProps {
  images: LightboxImage[];
  index: number;
  onSelect: (index: number) => void;
  /** A thumbnail came into view; what it returns is called as it leaves. */
  onReveal: (id: string) => () => void;
}

/**
 * Thumbnail rail, shown only when there is more than one image. Virtualized: a
 * long conversation holds far more images than it shows.
 */
function LightboxRailImpl({
  images,
  index,
  onSelect,
  onReveal,
}: LightboxRailProps): ReactElement | null {
  const listRef = useRef<VirtuosoHandle>(null);
  const count = images.length;

  useEffect(() => {
    listRef.current?.scrollToIndex({ index, align: "center" });
  }, [index]);

  if (count < 2) return null;
  return (
    <div className="flex shrink-0 justify-center px-6 pb-6">
      <div className="flex max-w-full overflow-hidden rounded-lg border border-white/10 bg-black/45 px-1 leading-0 backdrop-blur-md">
        <Virtuoso
          // The images around the first arrive later: the rail grows and that
          // one moves along it, so the list starts again, centred on it.
          key={count}
          ref={listRef}
          horizontalDirection
          data={images}
          fixedItemHeight={SLOT_WIDTH}
          initialTopMostItemIndex={{ index, align: "center" }}
          computeItemKey={(_, image) => image.id}
          style={{ width: count * SLOT_WIDTH, maxWidth: "100%", height: 64 }}
          itemContent={(position, image) => (
            <Thumbnail
              image={image}
              active={position === index}
              position={position}
              onSelect={onSelect}
              onReveal={onReveal}
            />
          )}
        />
      </div>
    </div>
  );
}

const Thumbnail = memo(function Thumbnail({
  image,
  active,
  position,
  onSelect,
  onReveal,
}: {
  image: LightboxImage;
  active: boolean;
  position: number;
  onSelect: (index: number) => void;
  onReveal: (id: string) => () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  useEffect(() => onReveal(image.id), [image.id, onReveal]);
  return (
    <div className="px-1 py-2">
      <button
        type="button"
        onClick={() => onSelect(position)}
        aria-label={t("conversation.stream.lightboxRail.show", "Show {{image}}", {
          image: image.alt || t("conversation.stream.markdownImage.image", "image"),
        })}
        aria-current={active ? "true" : undefined}
        className={cn(
          "block size-12 overflow-hidden rounded-md border transition-all",
          active ? "border-primary opacity-100" : "border-white/15 opacity-55 hover:opacity-90",
        )}
      >
        {image.src ? (
          <img
            src={image.src}
            alt=""
            decoding="async"
            className="size-full object-cover"
            draggable={false}
          />
        ) : (
          <span className="flex size-full items-center justify-center bg-white/5">
            {image.loading ? (
              <Loader2Icon className="size-4 animate-spin text-white/50" aria-hidden="true" />
            ) : (
              <ImageOffIcon className="size-4 text-white/50" aria-hidden="true" />
            )}
          </span>
        )}
      </button>
    </div>
  );
});

// Re-rendered by every pointer-rate zoom/pan update otherwise, re-creating each
// thumbnail button and its click closure.
export const LightboxRail = memo(LightboxRailImpl);
