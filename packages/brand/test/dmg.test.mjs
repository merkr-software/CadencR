import assert from "node:assert/strict";
import test from "node:test";
import { renderAsset } from "../src/assets.mjs";
import { pngDensity, rawPixels } from "../src/encode/raster.mjs";
import { DMG_LAYOUT, dmgBackgroundSvg } from "../src/svg/dmg.mjs";
import { desktop } from "../src/targets/desktop.mjs";
import { EMERALD, SOFT } from "../src/tokens.mjs";

const BANNED_SVG = /<(text|image|foreignObject|style|filter)\b|Gradient|feGaussianBlur/i;

test("dmgBackgroundSvg renders pedestals, contrast nameplates, and arrow without host-dependent SVG", () => {
  const svg = dmgBackgroundSvg();
  assert.match(svg, new RegExp(`viewBox="0 0 ${DMG_LAYOUT.width} ${DMG_LAYOUT.height}"`));
  assert.match(svg, new RegExp(`width="${DMG_LAYOUT.width}" height="${DMG_LAYOUT.height}"`));
  assert.doesNotMatch(svg, BANNED_SVG);

  // Two SOFT contrast nameplates for macOS Finder's black labels on backgroundType=2.
  const nameplates = svg.match(new RegExp(`y="269"[^>]*fill="${SOFT}"`, "g")) ?? [];
  assert.equal(nameplates.length, 2, "expected one SOFT label nameplate per icon");
  assert.match(svg, new RegExp(`fill="${EMERALD}"`), "expected emerald transfer indicator");
});

test("desktop DMG volume icon matches the full Retina ICNS ladder with flat vector SVGs", () => {
  const byPath = new Map(desktop.assets.map((asset) => [asset.path, asset]));
  const appIcon = byPath.get("icons/icon.icns");
  const volume = byPath.get("build/dmg-volume.icns");

  assert.ok(volume, "missing build/dmg-volume.icns");
  assert.equal(volume.kind, "icns");
  assert.deepEqual(
    volume.entries.map(({ type, size }) => ({ type, size })),
    appIcon.entries.map(({ type, size }) => ({ type, size })),
    "dmg-volume.icns must match icons/icon.icns Retina chunk ladder",
  );

  for (const thunk of new Set(volume.entries.map((entry) => entry.svg))) {
    const svg = thunk();
    assert.match(svg, /viewBox="0 0 1024 1024"/);
    assert.match(svg, new RegExp(`fill="${EMERALD}"`));
    assert.doesNotMatch(svg, BANNED_SVG);
  }
});

test("desktop DMG backgrounds rasterize at 1x/72 DPI and @2x/144 DPI for Aqua HiDPI TIFF", async () => {
  const byPath = new Map(desktop.assets.map((asset) => [asset.path, asset]));
  const cases = [
    ["build/dmg-background.png", DMG_LAYOUT.width, DMG_LAYOUT.height, 72],
    ["build/dmg-background@2x.png", DMG_LAYOUT.width * 2, DMG_LAYOUT.height * 2, 144],
  ];

  for (const [assetPath, width, height, expectedDpi] of cases) {
    const asset = byPath.get(assetPath);
    assert.ok(asset, `missing ${assetPath}`);
    assert.equal(asset.opaque, true);
    assert.equal(asset.density, expectedDpi);

    const buf = await renderAsset(asset);
    const pixels = await rawPixels(buf);
    assert.equal(pixels.width, width);
    assert.equal(pixels.height, height);
    assert.equal(await pngDensity(buf), expectedDpi, `${assetPath} DPI must be ${expectedDpi}`);
  }
});
