import type { ReactElement } from "react";
import { HistoryIcon } from "lucide-react";
import { ContextCells } from "@/components/composer/ContextCells";
import { formatCompactTokens } from "@/components/usage/usage-chart-palette";
import { getContextUsageAppearance } from "@/lib/context-usage-appearance";
import { formatPercent } from "@/lib/format-number";
import { useUiTranslation } from "@/lib/i18n/ui";
import { contextUsageToShow, totalTokens, usageRatio, type ContextUsageState } from "@/types/agent";
import { HOME_META_CLASS } from "./home-row";

/**
 * How much of the model's window the conversation fills, in the gauge the
 * composer's meter unfolds. The tokens alone while the window is unknown.
 */
export function HomeContextGauge({
  usage,
  working,
}: {
  usage: ContextUsageState | null;
  working: boolean;
}): ReactElement | null {
  const { t, i18n } = useUiTranslation();
  const shown = contextUsageToShow(usage, working);
  if (!shown) return null;
  const ratio = usageRatio(shown);
  const used = formatCompactTokens(totalTokens(shown), i18n.language);
  const known = ratio !== null && shown.contextWindow != null;
  const figures = known
    ? t("workspace.home.status.contextFigures", "{{used}} of {{window}} tokens", {
        used,
        window: formatCompactTokens(shown.contextWindow ?? 0, i18n.language),
      })
    : t("workspace.home.status.contextTokens", "{{used}} tokens used", { used });
  const label = t("workspace.home.status.context", "Context");
  const share = known ? formatPercent(ratio, i18n.language) : null;
  const look = known ? getContextUsageAppearance(ratio, t) : null;
  return (
    <div className="flex flex-col gap-1.5" title={look?.verdict}>
      <div className="flex min-w-0 items-baseline gap-2 text-[12.5px] leading-5">
        <span className="font-medium">{label}</span>
        {shown.wasCompacted && <CompactedMark />}
        <span className={`ml-auto min-w-0 truncate ${HOME_META_CLASS}`}>{figures}</span>
        {share && <span className="shrink-0 font-semibold tabular-nums">{share}</span>}
      </div>
      {look && ratio !== null && (
        <div
          role="meter"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(ratio * 100)}
          aria-valuetext={`${share} (${figures})`}
        >
          <ContextCells ratio={ratio} tone={look.glowColor} />
        </div>
      )}
    </div>
  );
}

function CompactedMark(): ReactElement {
  const { t } = useUiTranslation();
  const label = t(
    "conversation.composer.contextWindowCard.compacted",
    "Compacted earlier in this conversation",
  );
  return (
    <span role="img" aria-label={label} title={label} className="self-center">
      <HistoryIcon aria-hidden className="size-3 text-[var(--acc-orange)]" />
    </span>
  );
}
