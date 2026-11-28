/**
 * Natural sizes of the markdown images a conversation shows, so an image can
 * hold its box before its bytes have decoded.
 *
 * An `<img>` with no size is 0 px tall until it decodes, then grows to the
 * picture's height. In a virtualized transcript that happens every time a row
 * mounts — on open, on scroll-back, after the blob cache let go — and each
 * growth moves every row below it: the transcript jumps. Once an image has
 * been seen, its size is known; the renderer reserves that box straight away
 * (`width`/`height` attributes on the `<img>`, the same box as a placeholder
 * while the bytes are fetched), so the row has its final height from its first
 * layout. Sizes persist on this device, so a conversation reopened after a
 * restart lays out still as well.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { z } from "zod";
import { readLocalJson, writeLocalJson } from "@/lib/local-json";
import { LruCache } from "@/lib/lru-cache";
import { translateUi } from "@/lib/i18n/ui";

/** An image's natural size, in CSS pixels. */
export interface ImageSize {
  width: number;
  height: number;
}

const STORAGE_KEY = "cadencr.markdown-image-sizes.v1";
/** Most recently seen sizes kept; older ones are relearned on their next load. */
const MAX_ENTRIES = 1000;
/** Keys of inline sources, kept for the session only (a `blob:` URL dies with it). */
const SESSION_KEY_PREFIX = "inline:";
/** Sizes learned in a burst (a conversation opening) are saved in one write. */
const SAVE_DELAY_MS = 2000;

const storedSizesSchema = z.array(
  z.tuple([z.string(), z.number().int().positive(), z.number().int().positive()]),
);

let sizes: LruCache<ImageSize> | null = null;
/** Mounted renderers of each image, told when its size is learned or forgotten. */
const listeners = new Map<string, Set<() => void>>();
/** Off-screen decodes under way, by image: all its renderers wait on the same one. */
const probes = new Map<string, Promise<boolean>>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let savesBeforeHide = false;
/** Set once a save failed: the sizes still work for the session, unsaved. */
let saveDisabled = false;

function sizeCache(): LruCache<ImageSize> {
  if (sizes) return sizes;
  sizes = new LruCache(MAX_ENTRIES);
  const stored = readLocalJson(STORAGE_KEY, storedSizesSchema, () =>
    translateUi(
      "conversation.stream.markdownImage.sizesReset",
      "Saved image sizes on this device were unreadable and have been reset.",
    ),
  );
  for (const [key, width, height] of stored ?? []) sizes.set(key, { width, height });
  return sizes;
}

function isPersisted(key: string): boolean {
  return !key.startsWith(SESSION_KEY_PREFIX);
}

function saveSizes(): void {
  if (saveTimer !== null) clearTimeout(saveTimer);
  saveTimer = null;
  const entries: [string, number, number][] = [];
  for (const [key, { width, height }] of sizeCache().entries()) {
    if (isPersisted(key)) entries.push([key, width, height]);
  }
  saveDisabled = !writeLocalJson(STORAGE_KEY, entries, () =>
    translateUi(
      "conversation.stream.markdownImage.sizesSaveFailed",
      "Could not save image sizes on this device",
    ),
  );
}

/** A window closing or reloading, or an app sent to the background, saves what the delay still held. */
function saveBeforeHide(): void {
  if (saveTimer !== null) saveSizes();
}

/** An iOS home-screen app killed from the switcher often gets no `pagehide`. */
function saveWhenHidden(): void {
  if (document.visibilityState === "hidden") saveBeforeHide();
}

function scheduleSave(): void {
  if (saveDisabled || saveTimer !== null) return;
  if (!savesBeforeHide) {
    savesBeforeHide = true;
    window.addEventListener("pagehide", saveBeforeHide);
    document.addEventListener("visibilitychange", saveWhenHidden);
  }
  saveTimer = setTimeout(saveSizes, SAVE_DELAY_MS);
}

function notify(key: string): void {
  for (const onChange of listeners.get(key) ?? []) onChange();
}

/** The size last seen for the image behind `key`, if any. */
export function knownImageSize(key: string): ImageSize | undefined {
  return sizeCache().get(key);
}

/**
 * The size last seen for the image behind `key`, re-rendering when it is
 * learned. Every renderer of one image — the opening tail preview and the list
 * behind it both render the last rows — takes it in the same commit, so they
 * never disagree on the row's height when one hands over to the other.
 */
export function useKnownImageSize(key: string | undefined): ImageSize | undefined {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (key === undefined) return () => {};
      const keyListeners = listeners.get(key) ?? new Set<() => void>();
      listeners.set(key, keyListeners);
      keyListeners.add(onChange);
      return () => {
        keyListeners.delete(onChange);
        if (keyListeners.size === 0) listeners.delete(key);
      };
    },
    [key],
  );
  return useSyncExternalStore(subscribe, () =>
    key === undefined ? undefined : knownImageSize(key),
  );
}

/** Records the natural size of the image behind `key`; zero sizes are not kept. */
export function rememberImageSize(key: string, size: ImageSize): void {
  const width = Math.round(size.width);
  const height = Math.round(size.height);
  if (width <= 0 || height <= 0) return;
  const cache = sizeCache();
  const known = cache.get(key);
  if (known?.width === width && known.height === height) return;
  cache.set(key, { width, height });
  if (isPersisted(key)) scheduleSave();
  notify(key);
}

/** Drops the size of an image that no longer loads: no box is held for bytes that never come. */
export function forgetImageSize(key: string): void {
  if (!sizeCache().delete(key)) return;
  if (isPersisted(key)) scheduleSave();
  notify(key);
}

/**
 * The key of an inline (`data:` or `blob:`) source, for this session only: a
 * digest of the source, not the source itself — megabytes for a base64
 * screenshot. A collision only costs a box the image corrects as it loads.
 */
export function inlineImageSizeKey(src: string): string {
  // 32-bit FNV-1a.
  let hash = 0x811c9dc5;
  for (let index = 0; index < src.length; index += 1) {
    hash = Math.imul(hash ^ src.charCodeAt(index), 0x01000193);
  }
  return `${SESSION_KEY_PREFIX}${src.length}:${(hash >>> 0).toString(36)}`;
}

/** A `width`/`height` attribute in pixels: undefined when absent, null when not a plain number (a percentage). */
function attributePixels(value: string | number | undefined): number | null | undefined {
  if (value === undefined) return undefined;
  const pixels =
    typeof value === "number" ? value : /^\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : NaN;
  return pixels > 0 ? pixels : null;
}

/**
 * The box an image takes once loaded. Markdown images are `height: auto`: a
 * `width` attribute (raw HTML `<img width="320">`) sets the width and the
 * natural ratio the height, which a `height` attribute only stands in for
 * until the bytes decode; without a `width`, the image takes its natural size.
 * Null when the box is not known yet: a width in percent, or no ratio.
 */
export function imageBox(
  natural: ImageSize | undefined,
  width: string | number | undefined,
  height: string | number | undefined,
): ImageSize | null {
  const givenWidth = attributePixels(width);
  if (givenWidth === undefined) return natural ?? null;
  if (givenWidth === null) return null;
  if (natural) {
    return { width: givenWidth, height: Math.round((givenWidth * natural.height) / natural.width) };
  }
  const givenHeight = attributePixels(height);
  return givenHeight ? { width: givenWidth, height: givenHeight } : null;
}

/**
 * Decodes `src` off screen and remembers its size under `key`, once at a time
 * per image: the opening tail preview and the list behind it mount the same
 * image together, and a row unmounted mid-decode still keeps what it found.
 * Resolves whether a size came out. A decode that fails leaves the image to
 * its `<img>`, whose own error shows that the bytes do not display.
 */
function probeImageSize(key: string, src: string): Promise<boolean> {
  const pending = probes.get(key);
  if (pending) return pending;
  const probe = new Image();
  probe.src = src;
  const sized = probe
    .decode()
    .then(
      () => {
        rememberImageSize(key, { width: probe.naturalWidth, height: probe.naturalHeight });
        return probe.naturalWidth > 0 && probe.naturalHeight > 0;
      },
      () => false,
    )
    .finally(() => probes.delete(key));
  probes.set(key, sized);
  return sized;
}

/**
 * Where an image's size stands for the renderer:
 * - `known`: reserve `size`, whatever the bytes are doing;
 * - `decoding`: the bytes are being decoded off screen, nothing to reserve yet;
 * - `unsized`: no size came out (bytes the decode refused): the `<img>` lays
 *   out, and reports a failure, on its own.
 */
type ImageSizeState =
  | { status: "known"; size: ImageSize }
  | { status: "decoding" }
  | { status: "unsized" };

/**
 * The size of the image behind `key`, decoding `src` off screen the first time
 * it is seen, so the image only enters the layout once its box is known.
 */
export function useImageSize(key: string, src: string): ImageSizeState {
  const known = useKnownImageSize(key);
  const [unsized, setUnsized] = useState<{ key: string; src: string } | null>(null);
  const needsDecode = known === undefined;
  useEffect(() => {
    if (!needsDecode) return undefined;
    let current = true;
    void probeImageSize(key, src).then((sized) => {
      if (current && !sized) setUnsized({ key, src });
    });
    return () => {
      current = false;
    };
  }, [key, needsDecode, src]);
  if (known) return { status: "known", size: known };
  if (unsized?.key === key && unsized.src === src) return { status: "unsized" };
  return { status: "decoding" };
}
