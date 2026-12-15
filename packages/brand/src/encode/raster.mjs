// The only module that imports sharp. Everything above it stays pure string
// building, so `src/index.mjs` is safe to import from browser and Electron code.
import sharp from "sharp";

// density 300 makes librsvg rasterize the 48-grid marks at enough internal
// resolution that the dot edges stay clean when downscaled to 16px.
const DENSITY = 300;

const dims = (size) => (typeof size === "number" ? { width: size, height: size } : size);

function finalizePng(pipeline, density) {
  const output = density == null ? pipeline : pipeline.withMetadata({ density });
  return output.png().toBuffer();
}

/** Transparent PNG at `size` (a number for squares, or `{width, height}`). */
export function png(svg, size, density) {
  const { width, height } = dims(size);
  return finalizePng(sharp(Buffer.from(svg), { density: DENSITY }).resize(width, height), density);
}

/**
 * Opaque flattened PNG — required for homescreen tiles, since iOS ignores
 * apple-touch-icon PNGs that carry an alpha channel, and for DMG backgrounds.
 */
export function opaquePng(svg, size, background, density) {
  const { width, height } = dims(size);
  return finalizePng(
    sharp(Buffer.from(svg), { density: DENSITY })
      .resize(width, height)
      .flatten({ background })
      .removeAlpha(),
    density,
  );
}

const pixelCache = new WeakMap();

/**
 * Decode a PNG to raw pixels for comparison. `--check` compares pixels rather
 * than bytes because the PNG *encoder* output is not stable across sharp /
 * libvips / zlib-ng versions or across platform prebuilds, while librsvg's
 * rasterization of a given SVG at a given size is.
 */
export function rawPixels(buf) {
  if (!pixelCache.has(buf)) {
    pixelCache.set(
      buf,
      sharp(buf)
        .raw()
        .toBuffer({ resolveWithObject: true })
        .then(({ data, info }) => ({
          data,
          width: info.width,
          height: info.height,
          channels: info.channels,
        })),
    );
  }
  return pixelCache.get(buf);
}

/** Read PNG DPI metadata (`pHYs` chunk), or undefined when absent. */
export async function pngDensity(buf) {
  const { density } = await sharp(buf).metadata();
  return density;
}
