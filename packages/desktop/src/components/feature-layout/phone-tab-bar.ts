import type { KeyboardEvent } from "react";

import { translateUi, type UiTranslator } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import type { BuiltinTabKind, TabKind } from "@/stores/feature-layout-schema";

import type { FeatureTabDef, FeatureTabs } from "./types";

/** The tabs the phone tab bar always shows, in order; every other tab goes under More. */
export const PHONE_BAR_TABS: readonly BuiltinTabKind[] = ["agent", "terminal", "git", "editor"];

/** A slot of the bar (or rail): icon over its label. */
export const PHONE_TAB_CLASS = cn(
  "relative flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1",
  "text-muted-foreground outline-none transition-colors aria-selected:text-primary",
  "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
);

/** Shorter names where the bar's label has a few characters of room. */
export function phoneTabLabel(
  tab: TabKind,
  def: Pick<FeatureTabDef, "label">,
  t: UiTranslator = translateUi,
): string {
  return tab === "editor" ? t("phone.tabs.files", "Files") : def.label;
}

export interface PhoneTabGroups {
  /** Tabs with a slot of their own in the bar. */
  bar: TabKind[];
  /** Tabs listed in the More sheet, in the layout's order. */
  more: TabKind[];
}

/**
 * Splits the pane's tabs between the bar and the More sheet. Only tabs the
 * layout holds and that have a definition count (an unavailable plugin's tab
 * stays hidden, as in the strip).
 */
export function splitPhoneTabs(tabIds: readonly TabKind[], tabs: FeatureTabs): PhoneTabGroups {
  const present = tabIds.filter((tab) => tabs[tab] != null);
  const inBar = new Set<TabKind>(PHONE_BAR_TABS);
  return {
    bar: PHONE_BAR_TABS.filter((tab) => present.includes(tab)),
    more: present.filter((tab) => !inBar.has(tab)),
  };
}

/**
 * Next tab to focus for an arrow key in the tablist (wraps), or null: the
 * orientation's arrows, Left/Right for the bar, Up/Down for a rail in a side
 * strip.
 */
export function rovingTabIndex(
  key: string,
  index: number,
  count: number,
  orientation: "horizontal" | "vertical" = "horizontal",
): number | null {
  if (count === 0) return null;
  const [previous, next] =
    orientation === "vertical" ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
  if (key === next) return (index + 1) % count;
  if (key === previous) return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/** Arrow keys, Home and End move focus between the bar's tabs (ARIA tabs pattern). */
export function moveFocusWithArrows(
  event: KeyboardEvent<HTMLElement>,
  orientation: "horizontal" | "vertical",
): void {
  const tabsInBar = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>(":scope > [role='tab']"),
  );
  const index = tabsInBar.findIndex((element) => element === document.activeElement);
  if (index === -1) return;
  const next = rovingTabIndex(event.key, index, tabsInBar.length, orientation);
  if (next === null) return;
  event.preventDefault();
  tabsInBar[next]?.focus();
}
