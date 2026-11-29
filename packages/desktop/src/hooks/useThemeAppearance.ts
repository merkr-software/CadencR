import { useMemo } from "react";
import { getTheme, isThemeId, type ThemeDefinition } from "@/lib/themes";
import { useThemePreviewStore } from "@/stores/theme-preview-store";
import { useHaloOverrideValue } from "./useHaloOverride";

/** Resolve the document material and its rendered layers from the same theme. */
export function useThemeAppearance(confirmedTheme: ThemeDefinition) {
  const previewId = useThemePreviewStore((state) => state.themeId);
  const theme = isThemeId(previewId) ? getTheme(previewId) : confirmedTheme;
  const override = useHaloOverrideValue(theme.id);
  return useMemo(() => ({ theme, override }), [theme, override]);
}
