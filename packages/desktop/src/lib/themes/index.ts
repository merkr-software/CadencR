export { applyThemeToDocument, readPersistedTheme, writePersistedThemeSettings } from "./apply";
export { DEFAULT_THEME_ID, THEME_LIST, allThemes, getTheme, parseThemeId } from "./registry";
export { setUserThemes } from "./user-registry";
export {
  DEFAULT_SYSTEM_DARK_THEME_ID,
  DEFAULT_SYSTEM_LIGHT_THEME_ID,
  SYSTEM_DARK_MEDIA_QUERY,
  THEME_FOLLOW_SYSTEM_SETTING_KEY,
  THEME_SETTING_KEY,
  THEME_SYSTEM_DARK_SETTING_KEY,
  THEME_USER_DISABLED_SETTING_KEY,
  THEME_SYSTEM_LIGHT_SETTING_KEY,
  isFollowSystemThemeEnabled,
  parseSystemAppearance,
  parseSystemDarkThemeId,
  parseSystemLightThemeId,
  readBrowserSystemAppearance,
  resolveActiveThemeId,
} from "./system";
export type {
  BuiltInThemeId,
  ThemeAppearance,
  ThemeDefinition,
  ThemeId,
  XTermPalette,
} from "./types";
