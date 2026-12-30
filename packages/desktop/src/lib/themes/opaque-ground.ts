import { chromeOf, hasTexture } from "./chrome";
import type { ThemeDefinition } from "./types";

/**
 * Whether a CSS color, as a theme writes it, lets nothing through. Only the
 * forms read here for certain count: anything else (a named color, a nested
 * function) is taken as see-through, which costs a little work, never a pixel.
 */
export function isOpaqueColor(value: string): boolean {
  const color = value.trim().toLowerCase();
  if (/^#(?:[0-9a-f]{3}f?|[0-9a-f]{6}(?:ff)?)$/.test(color)) return true;
  const args = /^(?:rgba?|hsla?|hwb|oklch|oklab|lch|lab|color)\(([^()]*)\)$/.exec(color)?.[1];
  if (args === undefined) return false;
  const alpha = args.includes("/") ? args.split("/")[1] : args.split(",")[3];
  if (alpha === undefined) return true;
  const share = Number.parseFloat(alpha);
  return alpha.trim().endsWith("%") ? share >= 100 : share >= 1;
}

/**
 * Whether what a pane paints `--background` is one opaque color, with nothing
 * of the theme's behind it to show: a wash of `--background` over it then
 * renders the same pixels as a mask that lets it through (stream-dissolve.css).
 */
export function hasOpaqueGround(theme: ThemeDefinition, background: string): boolean {
  return !hasTexture(chromeOf(theme).texture) && isOpaqueColor(background);
}
