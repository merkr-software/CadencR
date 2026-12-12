import { CADENCR_DARK_THEME } from "./cadencr-dark";
import { CADENCR_LIGHT_THEME } from "./cadencr-light";
import { NO_TEXTURE } from "./chrome";
import type { ThemeAppearance, ThemeDefinition } from "./types";

// The shared color rules live in theme-cadencr.css. The picker and logo use
// the same brand colors, while the live PTY stays dark in both appearances.
function terminalTheme(appearance: ThemeAppearance) {
  const base = appearance === "dark" ? CADENCR_DARK_THEME : CADENCR_LIGHT_THEME;
  return {
    id: `cadencr-terminal-${appearance}`,
    label: appearance === "dark" ? "CadencR Terminal Dark" : "CadencR Terminal Light",
    appearance,
    logo: base.logo,
    swatch: base.swatch,
    chrome: { chassis: "terminal", tabs: "block", texture: NO_TEXTURE },
    xterm: CADENCR_DARK_THEME.xterm,
  } satisfies ThemeDefinition;
}

export const TERMINAL_DARK_THEME = terminalTheme("dark");
export const TERMINAL_LIGHT_THEME = terminalTheme("light");
