import { getTheme, type BuiltInThemeId, type ThemeId } from "@/lib/themes";
import { isBuiltInThemeId } from "@/lib/themes/registry";
import { PIERRE_THEMES, pierreThemeOf } from "./shared/pierre-theme";
import type { PierreThemeName } from "./shared/pierre-theme-names";

export { ensurePierreThemesRegistered } from "./shared/pierre-theme";

// Every built-in theme has its palette: a new one without fails here.
const OF_BUILT_IN: Record<BuiltInThemeId, { name: PierreThemeName }> = PIERRE_THEMES;

export const getPierreThemeName = (themeId: ThemeId): PierreThemeName =>
  isBuiltInThemeId(themeId)
    ? OF_BUILT_IN[themeId].name
    : pierreThemeOf(themeId, getTheme(themeId).appearance);
