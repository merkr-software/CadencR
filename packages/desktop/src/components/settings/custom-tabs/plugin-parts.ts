import type { PluginMemberKind } from "@/api/generated";
import type { UiTranslator } from "@/lib/i18n/ui";

/** The parts a new plugin can start with, in the order the service lists them. */
export const PLUGIN_PARTS = ["tab", "page", "provider", "theme"] as const;
export type PluginPart = (typeof PLUGIN_PARTS)[number];

export const DEFAULT_PLUGIN_PARTS: ReadonlySet<PluginPart> = new Set(["tab"]);

/** A tab or a page alone has a folder of its own; anything else is a plugin of parts. */
export type CreatedKind = "tab" | "page" | "plugin";

export function createdKind(parts: ReadonlySet<PluginPart>): CreatedKind {
  const [only, ...others] = parts;
  return others.length === 0 && (only === "tab" || only === "page") ? only : "plugin";
}

/** What one part is called, wherever it is listed. */
export function pluginPartLabel(part: PluginMemberKind, t: UiTranslator): string {
  switch (part) {
    case "tab":
      return t("customPlugins.parts.tab", "Conversation tab");
    case "page":
      return t("customPlugins.parts.page", "Sidebar page");
    case "provider":
      return t("customPlugins.parts.provider", "Agent provider");
    case "theme":
      return t("customPlugins.parts.theme", "Theme");
    case "lsp":
      return t("customPlugins.parts.lsp", "Language server");
  }
}

/** One line for a plugin: what it adds, each kind once, then what it is for. */
export function pluginSummary(
  kinds: readonly PluginMemberKind[],
  description: string,
  t: UiTranslator,
): string {
  const names = [...new Set(kinds)].map((kind) => pluginPartLabel(kind, t));
  return [names.join(", "), description].filter(Boolean).join(" · ");
}
