import type { PluginIndicator, PluginIndicatorTone } from "@/api/generated";
import { formatAgo } from "@/lib/date-utils";
import type { UiTranslator } from "@/lib/i18n/ui";

import type { PluginIndicators } from "./indicators";

/** The status colors (DESIGN.md "Iconography & status colors"), as text color. */
const TONE_CLASS: Readonly<Record<PluginIndicatorTone, string>> = {
  neutral: "text-muted-foreground",
  info: "text-[var(--acc-cyan)]",
  success: "text-[var(--acc-green)]",
  warning: "text-[var(--acc-orange)]",
  error: "text-[var(--acc-red)]",
};

export function indicatorTone({ tone = "neutral" }: PluginIndicator): PluginIndicatorTone {
  return tone;
}

export function indicatorToneClass(indicator: PluginIndicator): string {
  return TONE_CLASS[indicatorTone(indicator)];
}

const URGENCY: readonly PluginIndicatorTone[] = ["error", "warning", "info", "success", "neutral"];

/** What a row short of room must not lose comes first; plugins of one color keep their order. */
export function mostUrgentFirst(plugins: readonly PluginIndicators[]): PluginIndicators[] {
  const rank = ({ first }: PluginIndicators) => URGENCY.indexOf(indicatorTone(first));
  return plugins.toSorted((a, b) => rank(a) - rank(b));
}

function toneName(tone: PluginIndicatorTone, t: UiTranslator): string | null {
  switch (tone) {
    case "neutral":
      return null;
    case "info":
      return t("customTabs.indicator.tone.info", "Info");
    case "success":
      return t("customTabs.indicator.tone.success", "Success");
    case "warning":
      return t("customTabs.indicator.tone.warning", "Warning");
    case "error":
      return t("customTabs.indicator.tone.error", "Error");
  }
}

/** What an indicator says beside its icon and text: its sentence, else what its color means. */
export function indicatorMeaning(indicator: PluginIndicator, t: UiTranslator): string | null {
  return indicator.tooltip ?? toneName(indicatorTone(indicator), t);
}

/** What one indicator says in words: its sentence, else its text and what its color means. */
export function indicatorSentence(indicator: PluginIndicator, t: UiTranslator): string {
  const { text, tooltip } = indicator;
  return tooltip ?? [text, toneName(indicatorTone(indicator), t)].filter(Boolean).join(" · ");
}

/**
 * What a plugin says about a conversation, on hover and to a screen reader:
 * its name, every indicator in words, and how old that is, since it stays
 * after the tab that set it stopped running.
 */
export function indicatorsLabel(plugin: PluginIndicators, t: UiTranslator): string {
  const said = plugin.all.map((indicator) => indicatorSentence(indicator, t)).filter(Boolean);
  const age = formatAgo(plugin.updatedAt);
  if (said.length < 2) {
    return [[plugin.name, ...said].join(": "), age].filter(Boolean).join(" · ");
  }
  return [[plugin.name, age].filter(Boolean).join(" · "), ...said].join("\n");
}
