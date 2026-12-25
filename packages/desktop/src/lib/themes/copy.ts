import type { CreateThemeRequest } from "@/api/generated";
import { chromeOf } from "./chrome";
import type { ThemeDefinition } from "./index";
import { readThemeCssVars, userThemeSlug } from "./user-theme";

/**
 * The request for a new theme called `label` that starts as a copy of `source`:
 * a complete, already-valid token set, never a blank theme to fill by hand.
 * Throws when the source's stylesheet has not loaded.
 */
export function copiedTheme(source: ThemeDefinition, label: string): CreateThemeRequest {
  return {
    label,
    appearance: source.appearance,
    cssVars: readThemeCssVars(source.id, source.cssVars),
    xterm: source.xterm,
    // The shape of the theme, not just its colors: without this a copy
    // of CadencR Dark loses the rail and its segmented tabs, and a copy
    // of Frost loses the field drifting behind the app.
    chrome: chromeOf(source),
    // A texture's image lives in the source theme's folder, so the file
    // has to be copied alongside the document that names it. Built-ins
    // have no folder — and no image — so this is only ever a user theme.
    copyAssetsFrom: userThemeSlug(source.id),
  };
}
