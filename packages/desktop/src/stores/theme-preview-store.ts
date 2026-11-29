import { create } from "zustand";
import type { ThemeId } from "@/lib/themes";

/** The highlighted palette choice, independent of the confirmed theme setting. */
export const useThemePreviewStore = create<{ themeId: ThemeId | null }>(() => ({
  themeId: null,
}));
