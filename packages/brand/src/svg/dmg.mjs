// macOS DMG installer artwork — Emerald Reserve dark graphite window background
// (660x400 logical, rasterized at 72 DPI 1x and 144 DPI @2x Retina) and
// machined disk volume icon (1024 grid, encoded into dmg-volume.icns).
//
// Everything stays flat vector geometry with outlined Figtree paths (no <text>,
// no gradients, no blurs) so librsvg rasterizes identically on macOS ARM and
// Linux x64 CI, keeping `pnpm brand:check` pixel-exact everywhere.
import { round } from "../geometry.mjs";
import { markBody } from "./mark.mjs";
import { outlinedText, outlinedWidth, TAGLINE, WORDMARK } from "./wordmark.mjs";
import { EMERALD, GROUND, HAIRLINE, INK, RAIL, RAISED, SOFT, STANDARD_CUT } from "../tokens.mjs";

/**
 * Single source of truth for the DMG window dimensions and icon placement.
 * `electron-builder.yml` and `electron-builder.local.yml` mirror these exact
 * numbers (guarded by `scripts/dmg-config.test.mjs`).
 */
export const DMG_LAYOUT = {
  width: 660,
  height: 400,
  iconSize: 112,
  iconTextSize: 13,
  appIcon: { x: 180, y: 206 },
  applicationsIcon: { x: 480, y: 206 },
};

const CENTER_X = DMG_LAYOUT.width / 2;
const CARD_WIDTH = 192;
const CARD_HEIGHT = 186;
const CARD_Y = 130;
const CARD_RADIUS = 20;

// macOS Finder locks icon labels to black text whenever a folder uses a custom
// background image (`backgroundType = 2`), even in Dark Mode. Seating a quiet
// SOFT (#A7A9AD) nameplate directly behind each icon's label band (y=276..287
// at iconSize=112, iconTextSize=13) gives 8.9:1 (WCAG AAA) contrast in both
// macOS Light and Dark Mode without overpowering the wordmark or emerald arrow.
const LABEL_BADGE_WIDTH = 128;
const LABEL_BADGE_HEIGHT = 26;
const LABEL_BADGE_Y = 269;
const LABEL_BADGE_RADIUS = 8;

// Subtle surface lifts tailored to the DMG's two pedestals:
// - Left card lifts above GROUND (#131416) so the #131416 Cadencr app icon
//   squircle edges separate crisply from its seat.
// - Right card carries a quiet emerald tint to mark the Applications drop zone.
const SOURCE_CARD_FILL = "#1c1e21";
const DROP_ZONE_FILL = "#151c19";

const TRAIL_DOTS = [
  { dx: -40, fill: INK, opacity: 0.16 },
  { dx: -29, fill: INK, opacity: 0.38 },
  { dx: 29, fill: EMERALD, opacity: 0.42 },
  { dx: 40, fill: EMERALD, opacity: 0.18 },
];

function pedestalSvg({ centerX, fill, stroke, strokeOpacity, strokeWidth, dashed = false }) {
  const cardX = centerX - CARD_WIDTH / 2;
  const labelX = centerX - LABEL_BADGE_WIDTH / 2;
  const dash = dashed ? ' stroke-dasharray="6 5" stroke-linecap="round"' : "";
  return `  <rect x="${cardX}" y="${CARD_Y}" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" rx="${CARD_RADIUS}" ry="${CARD_RADIUS}" fill="${fill}" stroke="${stroke}" stroke-opacity="${strokeOpacity}" stroke-width="${strokeWidth}"${dash}/>
  <rect x="${labelX}" y="${LABEL_BADGE_Y}" width="${LABEL_BADGE_WIDTH}" height="${LABEL_BADGE_HEIGHT}" rx="${LABEL_BADGE_RADIUS}" ry="${LABEL_BADGE_RADIUS}" fill="${SOFT}"/>`;
}

/**
 * 660x400 logical DMG window background.
 *
 * macOS Finder includes the ~28pt titlebar inside `WindowBounds.height`, so the
 * visible content viewport is ~660x372 anchored at top-left (0, 0). The masthead
 * and icon pedestals are optically centered inside that visible band, leaving
 * solid GROUND below y=372 so the bottom edge never clips artwork.
 */
export function dmgBackgroundSvg() {
  const { width, height, appIcon, applicationsIcon } = DMG_LAYOUT;
  const iconY = appIcon.y;

  const markSize = 36;
  const markScale = markSize / 48;
  const wordmarkCap = 20;
  const wordmarkWidth = outlinedWidth(WORDMARK, wordmarkCap);
  const lockupGap = 4;
  // The 48-grid mark carries ~5.7px blank left margin at 36px; offset by half
  // to optically center [mark + wordmark] over the centered tagline and cards.
  const lockupWidth = markSize + lockupGap + wordmarkWidth;
  const lockupLeft = round(CENTER_X - lockupWidth / 2 - 3);

  const lockupTop = 34;
  const wordmarkX = round(lockupLeft + markSize + lockupGap);
  const wordmarkBaseline = round(lockupTop + markSize / 2 + wordmarkCap / 2 - 0.5);

  const taglineCap = 10.5;
  const taglineWidth = outlinedWidth(TAGLINE, taglineCap);
  const taglineX = round(CENTER_X - taglineWidth / 2);
  const taglineBaseline = round(wordmarkBaseline + 23);

  const trailDots = TRAIL_DOTS.map(
    ({ dx, fill, opacity }) =>
      `  <circle cx="${CENTER_X + dx}" cy="${iconY}" r="2" fill="${fill}" fill-opacity="${opacity}"/>`,
  ).join("\n");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
  <rect width="${width}" height="${height}" fill="${GROUND}"/>
  <g transform="translate(${lockupLeft} ${lockupTop}) scale(${round(markScale)})">
    ${markBody(STANDARD_CUT, INK, EMERALD, "    ")}
  </g>
  ${outlinedText({ glyphs: WORDMARK, x: wordmarkX, y: wordmarkBaseline, height: wordmarkCap, fill: INK })}
  ${outlinedText({ glyphs: TAGLINE, x: taglineX, y: taglineBaseline, height: taglineCap, fill: SOFT })}
${pedestalSvg({ centerX: appIcon.x, fill: SOURCE_CARD_FILL, stroke: HAIRLINE, strokeOpacity: 0.65, strokeWidth: 1 })}
${pedestalSvg({ centerX: applicationsIcon.x, fill: DROP_ZONE_FILL, stroke: EMERALD, strokeOpacity: 0.45, strokeWidth: 1.5, dashed: true })}
${trailDots}
  <circle cx="${CENTER_X}" cy="${iconY}" r="19" fill="${EMERALD}"/>
  <path d="M${CENTER_X - 6.5} ${iconY} H${CENTER_X + 6} M${CENTER_X + 1.5} ${iconY - 5} L${CENTER_X + 6.5} ${iconY} L${CENTER_X + 1.5} ${iconY + 5}" fill="none" stroke="${GROUND}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
}

/**
 * Machined Emerald Reserve disk volume icon (1024 grid) for the mounted DMG
 * drive shown on the macOS Desktop and Finder sidebar.
 */
export function dmgVolumeIconSvg(cut, markScale) {
  const bayPath = "M108 704 H916 V732 A164 164 0 0 1 752 896 H272 A164 164 0 0 1 108 732 Z";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <rect x="108" y="128" width="808" height="768" rx="164" ry="164" fill="${RAISED}"/>
  <path d="${bayPath}" fill="${RAIL}"/>
  <line x1="114" y1="704" x2="910" y2="704" stroke="#2c2f34" stroke-width="6"/>
  <rect x="113" y="133" width="798" height="758" rx="159" ry="159" fill="none" stroke="${HAIRLINE}" stroke-width="10"/>
  <rect x="256" y="788" width="400" height="24" rx="12" ry="12" fill="#040506" stroke="#26292d" stroke-width="4"/>
  <circle cx="746" cy="800" r="18" fill="${EMERALD}"/>
  <g transform="translate(512 416) scale(${markScale}) translate(-24 -24)">
    ${markBody(cut, INK, EMERALD, "    ")}
  </g>
</svg>`;
}
