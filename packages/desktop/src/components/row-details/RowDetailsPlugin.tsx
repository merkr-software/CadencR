import type { ReactElement } from "react";
import type { PluginIndicator } from "@/api/generated";
import { IndicatorGlyph } from "@/components/plugin-tabs/IndicatorGlyph";
import { formatAgo } from "@/lib/date-utils";
import { useUiTranslation } from "@/lib/i18n/ui";
import { indicatorMeaning, indicatorToneClass } from "@/lib/plugin-tabs/indicator-view";
import type { PluginIndicators } from "@/lib/plugin-tabs/indicators";
import { cn } from "@/lib/utils";
import { DetailsSection } from "./DetailsSection";

/**
 * What a plugin's tab says of the conversation: every one of its indicators, as
 * its button draws them and in words, and how old they are, since they stay
 * after the tab that set them stopped running.
 */
export function RowDetailsPlugin({ plugin }: { plugin: PluginIndicators }): ReactElement {
  return (
    <DetailsSection
      title={plugin.name}
      aside={<span className="shrink-0 font-normal">{formatAgo(plugin.updatedAt)}</span>}
    >
      <PluginIndicatorList plugin={plugin} />
    </DetailsSection>
  );
}

/** Every indicator of a plugin's tab, as its button draws it and in words. */
export function PluginIndicatorList({ plugin }: { plugin: PluginIndicators }): ReactElement {
  return (
    <ul className="flex flex-col gap-1.5">
      {plugin.all.map((indicator, index) => (
        <Indicator key={index} indicator={indicator} />
      ))}
    </ul>
  );
}

function Indicator({ indicator }: { indicator: PluginIndicator }): ReactElement {
  const { t } = useUiTranslation();
  const { icon, text } = indicator;
  return (
    <li className="flex items-start gap-2 leading-4">
      <span
        className={cn(
          "inline-flex min-h-4 min-w-3.5 shrink-0 items-center gap-1 font-mono text-[11px] font-semibold [&_svg]:size-3.5",
          indicatorToneClass(indicator),
        )}
      >
        <IndicatorGlyph icon={icon} />
        {text}
      </span>
      <span className="min-w-0 break-words whitespace-pre-line text-foreground/85">
        {indicatorMeaning(indicator, t)}
      </span>
    </li>
  );
}
