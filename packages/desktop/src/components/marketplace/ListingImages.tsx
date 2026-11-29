import { useMarketplaceMedia } from "@/hooks/useMarketplaceMedia";
import { useObjectUrl } from "@/hooks/useObjectUrl";
import type { ListingMedia } from "@/lib/marketplace-media";

/**
 * A listing's signed icon, laid over its mark's fallback (an installed
 * provider's package icon, else the monogram) once loaded, so the mark never
 * changes size or flashes empty. Until then, or if it cannot load, the
 * fallback stays: a mark is never an error surface. The detail page reports
 * a failed icon, under its gallery or on its own line without one.
 */
export function ListingIcon({ media }: { media: ListingMedia }): React.JSX.Element | null {
  const query = useMarketplaceMedia(media, media.icon);
  const url = useObjectUrl(query.data);
  return url ? <img className="mp-mark-icon" src={url} alt="" draggable={false} /> : null;
}

/**
 * The first gallery image, laid over a kind's schematic art once loaded: what
 * a language server or custom tab looks like in use, where its art can only
 * draw a placeholder. The art stays underneath while it loads or if it fails.
 */
export function ListingCover({ media }: { media: ListingMedia }): React.JSX.Element | null {
  const image = media.gallery[0];
  const query = useMarketplaceMedia(media, image);
  const url = useObjectUrl(query.data);
  return url ? (
    <img className="mp-art-cover" src={url} alt={image?.caption ?? ""} draggable={false} />
  ) : null;
}
