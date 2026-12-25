import { memo, type ReactElement } from "react";

import type { TabAccessLevel } from "@/api/generated";
import { formatAgo } from "@/lib/date-utils";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  indicatorSentence,
  indicatorsLabel,
  indicatorTone,
  indicatorToneClass,
} from "@/lib/plugin-tabs/indicator-view";
import { useFeatureIndicators, type PluginIndicators } from "@/lib/plugin-tabs/indicators";
import { pluginTabInstanceId } from "@/lib/plugin-tabs/instance-id";
import { usePluginTabRuntimeStore } from "@/lib/plugin-tabs/runtime-store";
import { cn } from "@/lib/utils";

import { IndicatorGlyph } from "./IndicatorGlyph";
import { accessLevelCopy } from "./plugin-tab-access";
import { PluginTabAccessMark } from "./PluginTabAccess";

const SIGNAL_CLASS = "font-mono text-[11px] tabular-nums";

interface TabIdentity {
  featureId: number;
  pluginId: string;
}

function useTabIndicators({ featureId, pluginId }: TabIdentity): PluginIndicators | undefined {
  return useFeatureIndicators(featureId, true).find((shown) => shown.pluginId === pluginId);
}

/** What the tab says on its button: its badge, else its indicators. */
export const PluginTabSignal = memo(function PluginTabSignal({
  featureId,
  pluginId,
}: TabIdentity): ReactElement | null {
  const { t } = useUiTranslation();
  const instanceId = pluginTabInstanceId(featureId, pluginId);
  const badge = usePluginTabRuntimeStore((state) => state.badges[instanceId]);
  const indicators = useTabIndicators({ featureId, pluginId });
  if (badge) return <span className={cn(SIGNAL_CLASS, "text-primary")}>{badge}</span>;
  if (!indicators) return null;
  return (
    <span
      role="img"
      data-plugin-tab-indicators
      aria-label={indicatorsLabel(indicators, t)}
      className={cn("inline-flex shrink-0 items-center gap-1.5", SIGNAL_CLASS)}
    >
      {indicators.all.map((indicator, index) => (
        <span
          // Its place is what an indicator is known by: two may carry the same icon.
          key={index}
          data-plugin-tab-indicator={indicatorTone(indicator)}
          className={cn("inline-flex items-center gap-0.5", indicatorToneClass(indicator))}
        >
          <IndicatorGlyph icon={indicator.icon} />
          {indicator.text}
        </span>
      ))}
    </span>
  );
});

/**
 * What the tab's tooltip adds to its name: its indicators in words, and that
 * it runs commands or native code. Nothing for a tab with nothing of either.
 */
export function PluginTabDetails({
  level,
  ...tab
}: TabIdentity & { level: TabAccessLevel }): ReactElement | null {
  const { t } = useUiTranslation();
  const indicators = useTabIndicators(tab);
  if (level === "ui" && !indicators) return null;
  return (
    <span data-plugin-tab-details className="flex max-w-72 flex-col gap-1">
      {indicators?.all.map((indicator, index) => {
        const sentence = indicatorSentence(indicator, t);
        if (!sentence) return null;
        return (
          <span key={index} className="flex items-start gap-1.5">
            <span className={cn("mt-0.5", indicatorToneClass(indicator))}>
              <IndicatorGlyph icon={indicator.icon} />
            </span>
            {sentence}
          </span>
        );
      })}
      {indicators && <span className="text-[11px]">{formatAgo(indicators.updatedAt)}</span>}
      {level !== "ui" && (
        <span className="flex items-center gap-1.5">
          <PluginTabAccessMark level={level} />
          {accessLevelCopy(level, t).label}
        </span>
      )}
    </span>
  );
}
