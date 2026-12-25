import { useReducer, type ReactElement, type ReactNode } from "react";
import { FeatureMetaBadge } from "@/components/FeatureMetaBadge";
import { IndicatorGlyph } from "@/components/plugin-tabs/IndicatorGlyph";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  indicatorsLabel,
  indicatorTone,
  indicatorToneClass,
  mostUrgentFirst,
} from "@/lib/plugin-tabs/indicator-view";
import type { PluginIndicators } from "@/lib/plugin-tabs/indicators";
import { cn } from "@/lib/utils";

/** More plugins than this share one "+N" chip. */
const SHOWN = 3;

/**
 * What plugins say about a conversation, on its row: one chip per plugin, the
 * most urgent first. A chip is the plugin's first indicator exactly as its
 * tab's button draws it (an icon and a few characters, in a status color); the
 * hover tells the others.
 */
export function FeatureIndicatorBadges({
  indicators,
}: {
  indicators: readonly PluginIndicators[];
}): ReactElement {
  const ordered = mostUrgentFirst(indicators);
  return (
    <span data-feature-indicators className="contents">
      {ordered.slice(0, SHOWN).map((indicator) => (
        <PluginIndicatorChip key={indicator.pluginId} indicators={[indicator]} />
      ))}
      <MoreIndicators rest={ordered.slice(SHOWN)} />
    </span>
  );
}

/**
 * The same beside the title's fold (uniform rows), where nothing may wrap out
 * of sight: a row under 20rem shows the most urgent chip, then "+N" for the
 * others. Under 16rem and next to something else (`crowded`: the todo
 * progress, the machine), only its icon is left, which names them all on hover.
 */
export function FeatureIndicatorsBesideTitle({
  indicators,
  crowded,
}: {
  indicators: readonly PluginIndicators[];
  crowded: boolean;
}): ReactElement {
  const ordered = mostUrgentFirst(indicators);
  const fits = crowded ? "@max-[16rem]/feature-row:hidden" : undefined;
  return (
    <span data-feature-indicators className="contents">
      {crowded && (
        <PluginIndicatorChip
          indicators={ordered}
          textless
          className="hidden @max-[16rem]/feature-row:inline-flex"
        />
      )}
      <PluginIndicatorChip indicators={ordered.slice(0, 1)} className={fits} />
      {ordered.slice(1, SHOWN).map((indicator) => (
        <PluginIndicatorChip
          key={indicator.pluginId}
          indicators={[indicator]}
          className="hidden @xs/feature-row:inline-flex"
        />
      ))}
      <MoreIndicators rest={ordered.slice(1)} className={cn("@xs/feature-row:hidden", fits)} />
      <MoreIndicators rest={ordered.slice(SHOWN)} className="hidden @xs/feature-row:inline-flex" />
    </span>
  );
}

/** The first plugin's first indicator; the chip speaks for all of `indicators`. */
function PluginIndicatorChip({
  indicators,
  textless = false,
  className,
}: {
  indicators: readonly PluginIndicators[];
  textless?: boolean;
  className?: string;
}): ReactElement {
  const { icon, text } = indicators[0].first;
  return (
    <IndicatorChip indicators={indicators} className={className}>
      <IndicatorGlyph icon={icon} />
      {text && !textless && <span>{text}</span>}
    </IndicatorChip>
  );
}

/** The plugins without a chip of their own, in the color of the most urgent one. */
function MoreIndicators({
  rest,
  className,
}: {
  rest: readonly PluginIndicators[];
  className?: string;
}): ReactElement | null {
  if (rest.length === 0) return null;
  return (
    <IndicatorChip indicators={rest} className={className}>
      <span>+{rest.length}</span>
    </IndicatorChip>
  );
}

function IndicatorChip({
  indicators,
  className,
  children,
}: {
  indicators: readonly PluginIndicators[];
  className: string | undefined;
  children: ReactNode;
}): ReactElement {
  const { t } = useUiTranslation();
  // Hovering reads the age again: the row itself renders only on a change.
  const [, refreshAge] = useReducer((count: number) => count + 1, 0);
  const { first } = indicators[0];
  const label = indicators.map((plugin) => indicatorsLabel(plugin, t)).join("\n");
  return (
    <span
      role="img"
      data-feature-indicator={indicatorTone(first)}
      aria-label={label}
      title={label}
      onPointerEnter={refreshAge}
      className={cn("inline-flex shrink-0", className)}
    >
      <FeatureMetaBadge className={indicatorToneClass(first)}>{children}</FeatureMetaBadge>
    </span>
  );
}
