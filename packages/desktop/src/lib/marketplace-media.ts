import { z } from "zod";
import { customInstance } from "@/api/client";
import { requestSlots } from "./request-slots";
import { isListingKind, type ListingKind, type ListingVersion } from "./marketplace-listing-base";

/**
 * Listing media: the icon and gallery a catalog entry is shown with. The
 * signed catalog carries them as a `media` entry placed right after the entry
 * it describes (apps before listing media skip that kind). Images are fetched
 * through the service, which verifies them against the signed catalog, never
 * straight from their release URL.
 */
export interface MediaTarget {
  kind: ListingKind;
  id: string;
  version: string;
}

export type MediaType = "image/png" | "image/jpeg" | "image/webp";

export interface MediaImage {
  /** `icon` or `gallery-<n>`: the image's signed position, as the service names it. */
  slot: string;
  sha256: string;
  mediaType: MediaType;
  width: number;
  height: number;
  caption?: string;
}

export interface ListingMedia {
  target: MediaTarget;
  icon?: MediaImage;
  gallery: MediaImage[];
}

const MAX_GALLERY_IMAGES = 8;

const imageSchema = z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive(),
  media_type: z.enum(["image/png", "image/jpeg", "image/webp"]),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  caption: z.string().optional(),
});

const entrySchema = z.object({
  kind: z.literal("media"),
  package: z.object({
    media: z.object({
      target: z.object({ kind: z.string(), id: z.string(), version: z.string() }).strict(),
      icon: z.unknown().optional(),
      gallery: z.array(z.unknown()).optional(),
    }),
  }),
});

const describedSchema = z.object({
  kind: z.string(),
  package: z.record(z.string(), z.unknown()),
});
const identitySchema = z.object({ id: z.string(), version: z.string() });

/** Where a kind's body keeps its id and version. */
function bodyKey(kind: ListingKind): string {
  if (kind === "provider") return "agent";
  return kind === "page" ? "tab" : kind;
}

/** The kind, id and version of a top-level entry media may describe. */
function targetOf(raw: unknown): MediaTarget | null {
  const entry = describedSchema.safeParse(raw);
  if (!entry.success || !isListingKind(entry.data.kind)) return null;
  const kind = entry.data.kind;
  const identity = identitySchema.safeParse(entry.data.package[bodyKey(kind)]);
  return identity.success ? { kind, id: identity.data.id, version: identity.data.version } : null;
}

function image(raw: unknown, slot: string, withCaption: boolean): MediaImage | null {
  const parsed = imageSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { sha256, media_type, width, height, caption } = parsed.data;
  return {
    slot,
    sha256,
    mediaType: media_type,
    width,
    height,
    ...(withCaption && caption?.trim() ? { caption } : {}),
  };
}

/** A media entry as signed, or as a parsed catalog keeps a kind it does not know. */
const keptSchema = z.object({
  kind: z.literal("unknown"),
  declared: z.literal("media"),
  package: z.unknown(),
});
function signedForm(raw: unknown): unknown {
  const kept = keptSchema.safeParse(raw);
  return kept.success ? { kind: "media", package: kept.data.package } : raw;
}

/**
 * Whether `raw` can be a media entry, as signed or as kept: a cheap test, so
 * only media entries are parsed (the scan runs over every catalog entry).
 */
function mayBeMedia(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null || !("kind" in raw)) return false;
  if (raw.kind === "media") return true;
  return raw.kind === "unknown" && "declared" in raw && raw.declared === "media";
}

/** One entry's media, when it directly follows the entry it names. */
function consumed(previous: unknown, raw: unknown): ListingMedia | null {
  if (!mayBeMedia(raw)) return null;
  const entry = entrySchema.safeParse(signedForm(raw));
  const target = entry.success ? targetOf(previous) : null;
  if (!entry.success || !target) return null;
  const { target: declared, icon, gallery } = entry.data.package.media;
  if (declared.kind !== target.kind || declared.id !== target.id) return null;
  if (declared.version !== target.version) return null;
  const images = (gallery ?? [])
    .slice(0, MAX_GALLERY_IMAGES)
    .flatMap((item, index) => image(item, `gallery-${index + 1}`, true) ?? []);
  const iconImage = icon === undefined ? null : image(icon, "icon", false);
  if (!iconImage && images.length === 0) return null;
  return { target, gallery: images, ...(iconImage ? { icon: iconImage } : {}) };
}

export function mediaKey(kind: ListingKind, id: string, version: string): string {
  return `${kind}:${id}@${version}`;
}

const parsed = new WeakMap<readonly unknown[], ListingMedia[]>();

function packageMedia(packages: readonly unknown[]): ListingMedia[] {
  const cached = parsed.get(packages);
  if (cached) return cached;
  const media = packages.flatMap((raw, index) =>
    index === 0 ? [] : (consumed(packages[index - 1], raw) ?? []),
  );
  parsed.set(packages, media);
  return media;
}

/** Every catalog's listing media by `mediaKey`; the first catalog listing an entry wins. */
export function catalogMedia(
  catalogs: readonly (readonly unknown[] | undefined)[],
): Map<string, ListingMedia> {
  const media = new Map<string, ListingMedia>();
  for (const packages of catalogs) {
    for (const item of packages ? packageMedia(packages) : []) {
      const key = mediaKey(item.target.kind, item.target.id, item.target.version);
      if (!media.has(key)) media.set(key, item);
    }
  }
  return media;
}

/**
 * The media a listing is shown with at `version`: that version's own, else
 * the newest version's that has any (versions are listed newest first). A
 * revoked version never lends its media to another one.
 */
export function versionMedia(
  versions: readonly ListingVersion[],
  version?: string,
): ListingMedia | undefined {
  return (
    versions.find((entry) => entry.version === version)?.media ??
    versions.find((entry) => entry.media && !entry.blocked)?.media
  );
}

/**
 * Media requests in flight at once: on a cold service cache each one holds a
 * connection for a whole GitHub download, and a shelf of marks must not take
 * the six the browser allows per host.
 */
const withMediaSlot = requestSlots(2);

/**
 * Verified image bytes, served by the service from its signed catalog. The
 * digest names the exact image: the service answers only for that one. An
 * error body is decoded by the API client (`{error, code}`), like any other.
 */
export function marketplaceMediaBlob(
  target: MediaTarget,
  image: MediaImage,
  signal?: AbortSignal,
): Promise<Blob> {
  const path = [target.kind, target.id, target.version, image.slot]
    .map(encodeURIComponent)
    .join("/");
  return withMediaSlot(signal, () =>
    customInstance<Blob>({
      url: `/api/marketplace/media/${path}`,
      method: "GET",
      params: { sha256: image.sha256 },
      responseType: "blob",
      signal,
    }),
  );
}

const notSignedSchema = z.object({
  response: z.object({ data: z.object({ code: z.literal("MARKETPLACE_MEDIA_NOT_FOUND") }) }),
});

/**
 * The service signs no such image: this build read it from the catalog, but
 * the service's stricter rules refuse it. Retrying cannot change that, so the
 * image is simply not shown, as if the catalog had not listed it.
 */
export function isMediaNotSigned(error: unknown): boolean {
  return notSignedSchema.safeParse(error).success;
}

/** Images are content-addressed: the same bytes are fetched once, whoever lists them. */
export function marketplaceMediaQueryKey(image: MediaImage): readonly unknown[] {
  return ["/api/marketplace/media", image.sha256];
}
