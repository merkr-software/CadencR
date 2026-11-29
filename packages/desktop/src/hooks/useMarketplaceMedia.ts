import { useQueries, useQuery, type UseQueryOptions } from "@tanstack/react-query";
import {
  isMediaNotSigned,
  marketplaceMediaBlob,
  marketplaceMediaQueryKey,
  type ListingMedia,
  type MediaImage,
} from "@/lib/marketplace-media";

/**
 * Signed bytes never change for a digest: fetched once, kept while the
 * marketplace is open. An image the service does not sign is not retried.
 */
export function marketplaceMediaQuery(
  media: ListingMedia | undefined,
  image: MediaImage | undefined,
): UseQueryOptions<Blob, Error, Blob, readonly unknown[]> {
  return {
    queryKey: image ? marketplaceMediaQueryKey(image) : ["/api/marketplace/media", null],
    queryFn: ({ signal }) =>
      media && image
        ? marketplaceMediaBlob(media.target, image, signal)
        : Promise.reject(new Error("No listing media to load")),
    enabled: Boolean(media && image),
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    retry: (failures, error) => failures < 1 && !isMediaNotSigned(error),
  };
}

/** One listing image (the icon, typically) as a verified Blob. */
export function useMarketplaceMedia(
  media: ListingMedia | undefined,
  image: MediaImage | undefined,
) {
  return useQuery(marketplaceMediaQuery(media, image));
}

/** Every gallery image of `media`, in gallery order. */
export function useMarketplaceGallery(media: ListingMedia | undefined) {
  return useQueries({
    queries: (media?.gallery ?? []).map((image) => marketplaceMediaQuery(media, image)),
  });
}
