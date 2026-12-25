import { z } from "zod";
import { DeviceCache, textDigest } from "@/lib/device-cache";
import { translateUi } from "@/lib/i18n/ui";
import { LruCache } from "@/lib/lru-cache";

/** A height a visual took, and how wide it was then: its content wraps to its width. */
interface VisualSize {
  width: number;
  height: number;
}

interface RememberedVisual {
  /** Last seen first, one per width: a phone held both ways, a resized pane. */
  sizes: VisualSize[];
  /** The user asked to see the whole of a visual clipped at the inline cap. */
  expanded: boolean;
}

const MAX_WIDTHS = 3;
/** Widths this close wrap alike: a scrollbar or a rounding apart. */
const SAME_WIDTH_PX = 2;

const pixels = z.number().int().nonnegative();
const rowSchema = z.tuple([z.string(), z.boolean(), z.array(z.tuple([pixels, pixels]))]);

/**
 * Last rendered heights per visual source, and whether the user expanded it. A
 * visual only reports its height once its frame has loaded and drawn it: until
 * then, the one it had last time holds its place, on a remount (scrolling back,
 * a theme switch) as after a restart.
 */
const visuals = new DeviceCache<RememberedVisual, z.infer<typeof rowSchema>>({
  storageKey: "cadencr.visual-heights.v1",
  maxEntries: 500,
  rowSchema,
  toRow: (key, { sizes, expanded }) => [
    key,
    expanded,
    sizes.map(({ width, height }) => [width, height]),
  ],
  fromRow: ([key, expanded, sizes]) => [
    key,
    { expanded, sizes: sizes.map(([width, height]) => ({ width, height })) },
  ],
  resetNotice: () =>
    translateUi(
      "conversation.stream.visual.heightsReset",
      "Saved visual heights on this device were unreadable and have been reset.",
    ),
  saveFailure: () =>
    translateUi(
      "conversation.stream.visual.heightsSaveFailed",
      "Could not save visual heights on this device",
    ),
});

/** Digests are looked up on every render of a visual: each source is digested once. */
const digests = new LruCache<string>(200);

function keyOf(source: string): string {
  const known = digests.get(source);
  if (known) return known;
  const key = textDigest(source);
  digests.set(source, key);
  return key;
}

/** The width visuals were last laid out at: where the next one will be, before it is measured. */
let lastWidth: number | undefined;

function sizeNear(sizes: readonly VisualSize[], width: number | undefined): VisualSize | undefined {
  if (width === undefined) return sizes[0];
  return sizes.reduce<VisualSize | undefined>((best, size) => {
    const closer = !best || Math.abs(size.width - width) < Math.abs(best.width - width);
    return closer ? size : best;
  }, undefined);
}

/** The height `source` had, at about `width` when known, else where visuals were last drawn. */
export function rememberedHeight(source: string, width = lastWidth): number | undefined {
  return sizeNear(visuals.get(keyOf(source))?.sizes ?? [], width)?.height;
}

export function rememberHeight(source: string, height: number, width: number): void {
  const key = keyOf(source);
  const known = visuals.get(key);
  const size = { width: Math.round(width), height: Math.round(height) };
  lastWidth = size.width;
  const [latest] = known?.sizes ?? [];
  if (latest?.width === size.width && latest.height === size.height) return;
  const others = (known?.sizes ?? []).filter(
    (other) => Math.abs(other.width - size.width) > SAME_WIDTH_PX,
  );
  visuals.set(key, {
    sizes: [size, ...others].slice(0, MAX_WIDTHS),
    expanded: known?.expanded ?? false,
  });
}

export function rememberedExpanded(source: string): boolean {
  return visuals.get(keyOf(source))?.expanded ?? false;
}

/** Marks `source` expanded, at the full `height` it now shows. */
export function rememberExpanded(source: string, height: number, width: number): void {
  // The clipped heights of other widths no longer stand for it.
  visuals.set(keyOf(source), {
    sizes: [{ width: Math.round(width), height: Math.round(height) }],
    expanded: true,
  });
}
