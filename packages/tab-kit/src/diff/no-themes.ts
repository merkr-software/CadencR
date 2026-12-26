// Stands in for `@pierre/theming/themes` in the kit's build (see vite.config.ts):
// a tab's diff has the palettes of CadencR's themes, not the library's sixty.
import { normalizeTheme, type ThemeRegistrationAny } from "@shikijs/core";

export function createTheme({
  name,
  load,
}: {
  name: string;
  load: () => Promise<ThemeRegistrationAny>;
}): { name: string; load: () => Promise<ThemeRegistrationAny> } {
  return { name, load: async () => normalizeTheme(await load()) };
}

export const pierreThemes = { getThemes: (): never[] => [] };
export const shikiThemes = { getTheme: (): undefined => undefined };
