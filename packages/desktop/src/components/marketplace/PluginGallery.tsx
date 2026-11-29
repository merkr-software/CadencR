import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { ImageOff, RotateCw } from "lucide-react";
import { useQueryClient, type QueryClient, type UseQueryResult } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  marketplaceMediaQuery,
  useMarketplaceGallery,
  useMarketplaceMedia,
} from "@/hooks/useMarketplaceMedia";
import { useObjectUrl } from "@/hooks/useObjectUrl";
import { isTransportError, marketplaceError } from "@/lib/marketplace";
import { displayVersion, type MarketplaceListing } from "@/lib/marketplace-listings";
import {
  isMediaNotSigned,
  versionMedia,
  type ListingMedia,
  type MediaImage,
} from "@/lib/marketplace-media";
import { extensionForMime } from "@/lib/prompt-attachments";
import { openImageLightbox, type LightboxImage } from "@/stores/image-lightbox-store";
import { Section } from "./PluginDetailSections";

type BlobQuery = UseQueryResult<Blob, Error>;

interface Shown {
  image: MediaImage;
  query: BlobQuery | undefined;
}

/** Thumbnails keep their signed aspect ratio from 1:2 to 3:1, cropped beyond it. */
const MAX_THUMB_RATIO = 3;
const MIN_THUMB_RATIO = 1 / 2;

function thumbAspect({ width, height }: MediaImage): string {
  const ratio = width / height;
  if (ratio > MAX_THUMB_RATIO) return `${MAX_THUMB_RATIO} / 1`;
  if (ratio < MIN_THUMB_RATIO) return `1 / ${1 / MIN_THUMB_RATIO}`;
  return `${width} / ${height}`;
}

/** A failure Retry may fix: an image the service does not sign is dropped instead. */
function failedToLoad(query: BlobQuery): boolean {
  return query.isError && !isMediaNotSigned(query.error);
}

/** An image fetch has no outcome to recheck: a lost connection is just that. */
function failureReason(error: unknown, t: UiTranslator): string {
  if (isTransportError(error))
    return t(
      "marketplace.pluginGallery.connectionLost",
      "The connection to Cadencr was lost or timed out.",
    );
  return marketplaceError(error, t) ?? "";
}

function imageLabel(image: MediaImage, position: number, count: number, t: UiTranslator): string {
  return (
    image.caption ??
    t("marketplace.pluginGallery.screenshotOf", "Screenshot {{position}} of {{total}}", {
      position,
      total: count,
    })
  );
}

/**
 * What the viewer steps through: every image shown, in gallery order. One
 * still loading is fetched by the viewer itself (the same query, so never
 * twice); one that failed stays unavailable there.
 */
function viewerImages(
  shown: readonly Shown[],
  media: ListingMedia,
  listingId: string,
  queryClient: QueryClient,
  t: UiTranslator,
): LightboxImage[] {
  return shown.map(({ image, query }, position) => {
    const blob = query?.data;
    const extension = extensionForMime(image.mediaType) ?? "png";
    return {
      id: `${image.sha256}-${image.slot}`,
      src: null,
      alt: imageLabel(image, position + 1, shown.length, t),
      ...(image.caption ? { title: image.caption } : {}),
      fileName: `${listingId}-${media.target.version}-${image.slot}.${extension}`,
      mediaType: image.mediaType,
      ...(blob
        ? { blob }
        : query?.isError
          ? {}
          : { load: () => queryClient.fetchQuery(marketplaceMediaQuery(media, image)) }),
    };
  });
}

/**
 * The gallery a listing's signed media carries for `version`: thumbnails at
 * their signed aspect ratio (so nothing moves as they load), each opening the
 * shared image viewer, whose arrows step through the whole gallery. It also
 * reports the hero mark's icon when that fails, since a mark never does.
 */
export function PluginGallery({
  listing,
  version,
}: {
  listing: MarketplaceListing;
  version: string;
}): React.JSX.Element | null {
  const media = versionMedia(listing.versions, version || undefined);
  const mark = versionMedia(listing.versions, displayVersion(listing));
  if (!media?.gallery.length && !mark?.icon) return null;
  return <GalleryBody key={media?.target.version} listing={listing} media={media} mark={mark} />;
}

function GalleryBody({
  listing,
  media,
  mark,
}: {
  listing: MarketplaceListing;
  media: ListingMedia | undefined;
  mark: ListingMedia | undefined;
}): React.JSX.Element | null {
  const { t } = useUiTranslation();
  const queryClient = useQueryClient();
  const queries = useMarketplaceGallery(media);
  const icon = useMarketplaceMedia(mark, mark?.icon);
  const shown: Shown[] = (media?.gallery ?? []).flatMap((image, index) => {
    const query = queries[index];
    return query?.isError && isMediaNotSigned(query.error) ? [] : [{ image, query }];
  });
  const failed = [...queries, icon].filter(failedToLoad);
  const alert = failed.length > 0 ? <GalleryAlert failed={failed} /> : null;
  // Without a gallery to show, only a failure is worth a line: no empty band.
  if (!media || shown.length === 0) return alert;
  const count = shown.length;
  const open = (index: number) =>
    openImageLightbox(viewerImages(shown, media, listing.id, queryClient, t), index);
  return (
    <Section
      title={t("marketplace.pluginGallery.screenshots", "Screenshots · {{count}}", { count })}
    >
      <ul className="mp-gallery" aria-label={t("marketplace.pluginGallery.gallery", "Gallery")}>
        {shown.map(({ image, query }, index) => (
          <li key={image.slot} className="mp-gallery-item">
            <GalleryThumb
              image={image}
              query={query}
              label={imageLabel(image, index + 1, count, t)}
              onOpen={() => open(index)}
            />
            {image.caption && <p className="mp-gallery-caption">{image.caption}</p>}
          </li>
        ))}
      </ul>
      {alert}
    </Section>
  );
}

function GalleryAlert({ failed }: { failed: readonly BlobQuery[] }): React.JSX.Element {
  const { t } = useUiTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-xs text-destructive">
        {t(
          "marketplace.pluginGallery.someImagesFailed",
          "Some images could not be loaded: {{reason}}",
          { reason: failureReason(failed[0]?.error, t) },
        )}
      </p>
      <Button
        size="sm"
        variant="outline"
        onClick={() => failed.forEach((query) => query.refetch())}
      >
        <RotateCw aria-hidden="true" />
        {t("marketplace.pluginGallery.retry", "Retry")}
      </Button>
    </div>
  );
}

function GalleryThumb({
  image,
  query,
  label,
  onOpen,
}: {
  image: MediaImage;
  query: BlobQuery | undefined;
  label: string;
  onOpen: () => void;
}): React.JSX.Element {
  const { t } = useUiTranslation();
  const url = useObjectUrl(query?.data);
  return (
    <button
      type="button"
      className="mp-gallery-thumb"
      style={{ aspectRatio: thumbAspect(image) }}
      aria-label={label}
      onClick={onOpen}
    >
      {url ? (
        <img src={url} alt="" draggable={false} />
      ) : query?.isError ? (
        <span className="grid h-full w-full place-items-center text-muted-foreground">
          <ImageOff
            aria-label={t("marketplace.pluginGallery.imageUnavailable", "Image unavailable")}
            className="size-5"
          />
        </span>
      ) : (
        <Skeleton
          role="status"
          aria-label={t("marketplace.pluginGallery.loadingImage", "Loading image")}
          className="h-full w-full rounded-none"
        />
      )}
    </button>
  );
}
