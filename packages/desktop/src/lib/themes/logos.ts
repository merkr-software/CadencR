import { INK, INK_LIGHT } from "@cadencr/brand";
import type { ThemeLogo, ThemeLogoVariant } from "./types";

/**
 * What a theme chooses of the "Index Dots" brand mark: the ink of its ring,
 * light on dark grounds and graphite on light ones. The core is not here: it
 * always takes the theme's `--primary` (see `CadencrLogo`).
 */
const CADENCR_LOGO_DISPLAY_SCALE = 1.1;

export const CADENCR_THEME_LOGOS: Record<ThemeLogoVariant, ThemeLogo> = {
  dark: {
    ink: INK,
    alt: "Cadencr",
    variant: "dark",
    displayScale: CADENCR_LOGO_DISPLAY_SCALE,
  },
  light: {
    ink: INK_LIGHT,
    alt: "Cadencr",
    variant: "light",
    displayScale: CADENCR_LOGO_DISPLAY_SCALE,
  },
};
