import { KIT_BASE_CSS } from "./visual-kit-base";
import { KIT_BLOCKS_CSS } from "./visual-kit-blocks";
import { KIT_MOTION_CSS } from "./visual-kit-motion";
import { KIT_TONE_CSS } from "./visual-kit-tones";

/**
 * The stylesheet every HTML visual starts from: Cadencr's look on top of the
 * theme tokens, the MCP Apps standard variable names mapped onto them, and
 * the classes the `/cadencr:visualize` skill documents. Agents add their own
 * CSS after it. Tone rules come last so a tone class beats a block's default.
 */
export const VISUAL_KIT_CSS = [KIT_BASE_CSS, KIT_BLOCKS_CSS, KIT_MOTION_CSS, KIT_TONE_CSS].join(
  "\n",
);
