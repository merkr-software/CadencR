// Every brand asset the desktop app ships: the in-app logo SVGs, the PWA and
// favicon set served to browsers (remote access), and the Electron app icons.
//
// Root-level copies (favicon.ico, apple-touch-icon*.png) matter: browsers and
// iOS auto-probe them, and our SPA answers unknown paths with index.html, which
// iOS treats as a broken icon.
import { DMG_LAYOUT, dmgBackgroundSvg, dmgVolumeIconSvg } from "../svg/dmg.mjs";
import {
  adaptiveFaviconSvg,
  appIconSvg,
  faviconIcoEntries,
  markSvg,
  tileStandard,
  tileSvg,
} from "../svg/mark.mjs";
import {
  EMERALD,
  EMERALD_DEEP,
  FAVICON_CUT as FAV,
  INK,
  INK_LIGHT,
  STANDARD_CUT as STD,
} from "../tokens.mjs";

const appStandard = () => appIconSvg(STD, 17);
const appSmall = () => appIconSvg(FAV, 16);
const volumeStandard = () => dmgVolumeIconSvg(STD, 11.2);
const volumeSmall = () => dmgVolumeIconSvg(FAV, 10.5);

// Retina pairs intentionally repeat physical sizes under their scale-aware
// chunk identifiers; only ≤32px entries take the thicker favicon cut.
const icnsEntries = (small, standard) => [
  { type: "ic04", size: 16, svg: small },
  { type: "ic11", size: 32, svg: small },
  { type: "ic05", size: 32, svg: small },
  { type: "ic12", size: 64, svg: standard },
  { type: "ic07", size: 128, svg: standard },
  { type: "ic13", size: 256, svg: standard },
  { type: "ic08", size: 256, svg: standard },
  { type: "ic14", size: 512, svg: standard },
  { type: "ic09", size: 512, svg: standard },
  { type: "ic10", size: 1024, svg: standard },
];

export const desktop = {
  name: "desktop",
  root: "packages/desktop",
  assets: [
    // ─── In-app logo (consumed by src/lib/themes/logos.ts) ─────────────────
    { path: "assets/cadencr-mark-dark.svg", kind: "svg", svg: () => markSvg(STD, INK, EMERALD) },
    {
      path: "assets/cadencr-mark-light.svg",
      kind: "svg",
      svg: () => markSvg(STD, INK_LIGHT, EMERALD_DEEP),
    },

    // ─── PWA + favicon set (public/, linked from index.html) ───────────────
    // Homescreen tiles are opaque: iOS ignores apple-touch-icons with alpha.
    { path: "public/favicon.svg", kind: "svg", svg: () => adaptiveFaviconSvg(FAV) },
    { path: "public/favicon.ico", kind: "ico", entries: faviconIcoEntries() },
    {
      path: "public/apple-touch-icon.png",
      kind: "png",
      size: 180,
      opaque: true,
      svg: tileStandard,
    },
    {
      path: "public/apple-touch-icon-precomposed.png",
      kind: "png",
      size: 180,
      opaque: true,
      svg: tileStandard,
    },
    { path: "public/icons/icon-192.png", kind: "png", size: 192, opaque: true, svg: tileStandard },
    { path: "public/icons/icon-512.png", kind: "png", size: 512, opaque: true, svg: tileStandard },
    // Maskable: mark shrunk inside the safe circle so squircle/circle crops keep it.
    {
      path: "public/icons/icon-maskable-512.png",
      kind: "png",
      size: 512,
      opaque: true,
      svg: () => tileSvg(STD, 0.74),
    },

    // ─── Electron app icons (icons/, referenced by electron-builder) ───────
    // Linux packages consume the PNG directory and select the closest size.
    { path: "icons/16x16.png", kind: "png", size: 16, svg: appSmall },
    { path: "icons/32x32.png", kind: "png", size: 32, svg: appSmall },
    { path: "icons/48x48.png", kind: "png", size: 48, svg: appStandard },
    { path: "icons/64x64.png", kind: "png", size: 64, svg: appStandard },
    { path: "icons/128x128.png", kind: "png", size: 128, svg: appStandard },
    { path: "icons/256x256.png", kind: "png", size: 256, svg: appStandard },
    { path: "icons/512x512.png", kind: "png", size: 512, svg: appStandard },
    { path: "icons/icon.png", kind: "png", size: 512, svg: appStandard },
    {
      path: "icons/icon.ico",
      kind: "ico",
      entries: [
        { size: 16, svg: appSmall },
        { size: 32, svg: appSmall },
        { size: 48, svg: appSmall },
        { size: 256, svg: appStandard },
      ],
    },
    {
      path: "icons/icon.icns",
      kind: "icns",
      entries: icnsEntries(appSmall, appStandard),
    },

    // ─── macOS DMG installer artwork (build/, referenced by electron-builder) ─
    // dmg-builder detects the sibling @2x PNG and bundles both into an Aqua
    // HiDPI TIFF via `tiffutil -cathidpicheck`. Explicit 72 / 144 DPI metadata
    // gives both layers the exact same 660x400pt logical size.
    {
      path: "build/dmg-background.png",
      kind: "png",
      size: { width: DMG_LAYOUT.width, height: DMG_LAYOUT.height },
      density: 72,
      opaque: true,
      svg: dmgBackgroundSvg,
    },
    {
      path: "build/dmg-background@2x.png",
      kind: "png",
      size: { width: DMG_LAYOUT.width * 2, height: DMG_LAYOUT.height * 2 },
      density: 144,
      opaque: true,
      svg: dmgBackgroundSvg,
    },
    {
      path: "build/dmg-volume.icns",
      kind: "icns",
      entries: icnsEntries(volumeSmall, volumeStandard),
    },
  ],
};
