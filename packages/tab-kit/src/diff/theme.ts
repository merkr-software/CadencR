import { useSyncExternalStore } from "react";

import { ensurePierreThemesRegistered, pierreThemeOf } from "@/components/diff/shared/pierre-theme";

/** What the SDK sets on the page when CadencR's theme changes. */
const ATTRIBUTES = ["data-cadencr-theme", "data-appearance"];

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributeFilter: ATTRIBUTES });
  return () => observer.disconnect();
}

const appearanceNow = (): "dark" | "light" =>
  document.documentElement.dataset.appearance === "light" ? "light" : "dark";

/** The syntax palette that goes with the theme CadencR shows. */
export function useDiffTheme(): { theme: string; themeType: "dark" | "light" } {
  ensurePierreThemesRegistered();
  const themeType = useSyncExternalStore(subscribe, appearanceNow);
  const id = useSyncExternalStore(
    subscribe,
    () => document.documentElement.dataset.cadencrTheme ?? "",
  );
  return { theme: pierreThemeOf(id, themeType), themeType };
}
