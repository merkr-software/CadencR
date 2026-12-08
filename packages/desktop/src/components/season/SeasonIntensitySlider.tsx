import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Slider } from "@/components/ui/slider";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  clampSeasonIntensity,
  MAX_SEASON_INTENSITY,
  MIN_SEASON_INTENSITY,
  SEASON_INTENSITY_STEPS,
  type SeasonIntensity,
} from "@/lib/season/season-intensity";
import { useSeasonIntensity } from "@/lib/season/season-setting";
import { cn } from "@/lib/utils";

/**
 * The reglette that slides out above the season button: five steps of snowfall,
 * each named for what the sky does, from a handful of flakes to a Canadian
 * blizzard.
 *
 * Two sources of truth meet here. The thumb follows the drag locally, because a
 * controlled slider fed only by the confirmed setting would sit still under the
 * pointer until the round trip landed. The write goes out on release rather
 * than per pixel, since each step is a workspace setting and a drag across all
 * five would otherwise queue five of them.
 */
export function SeasonIntensitySlider(): ReactElement {
  const { t } = useUiTranslation();
  const { intensity, setIntensity, isLoading, isSaving } = useSeasonIntensity();
  const [draft, setDraft] = useState<SeasonIntensity>(intensity);
  const requested = useRef<SeasonIntensity | null>(null);

  /**
   * Take the confirmed step unless it is the echo of a write still travelling.
   * An answer about an earlier step must not drag the thumb back mid-drag. Once
   * the write settles, landed or refused, the backend has the last word, which
   * is also what undoes a drag whose write never made it.
   */
  useEffect(() => {
    if (requested.current !== null && requested.current !== intensity && isSaving) return;
    requested.current = null;
    setDraft(intensity);
  }, [intensity, isSaving]);

  const commit = useCallback(
    (next: number): void => {
      const step = clampSeasonIntensity(next);
      requested.current = step;
      setIntensity(step);
    },
    [setIntensity],
  );

  // Literal keys on purpose: the catalog test reads them out of `t()` calls, so
  // a table of dynamic keys would leave the copy unchecked.
  const names = useMemo<Record<SeasonIntensity, string>>(
    () => ({
      1: t("appearance.season.intensity.flurry", "Light flurry"),
      2: t("appearance.season.intensity.light", "Light snow"),
      3: t("appearance.season.intensity.steady", "Steady snow"),
      4: t("appearance.season.intensity.storm", "Snowstorm"),
      5: t("appearance.season.intensity.blizzard", "Canadian blizzard"),
    }),
    [t],
  );
  const label = t("appearance.season.intensity.label", "Snowfall");

  return (
    <div className="flex w-48 flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
          {label}
        </span>
        <span className="truncate text-[11px] font-medium text-foreground">{names[draft]}</span>
      </div>
      <Slider
        min={MIN_SEASON_INTENSITY}
        max={MAX_SEASON_INTENSITY}
        step={1}
        value={[draft]}
        disabled={isLoading}
        thumbProps={{ "aria-label": label, "aria-valuetext": names[draft] }}
        onValueChange={([next]) => {
          if (next !== undefined) setDraft(clampSeasonIntensity(next));
        }}
        onValueCommit={([next]) => {
          if (next !== undefined) commit(next);
        }}
      />
      <div className="flex justify-between px-1.5" aria-hidden="true">
        {SEASON_INTENSITY_STEPS.map((step) => (
          <span
            key={step}
            className={cn(
              "size-1 rounded-full transition-colors",
              step <= draft ? "bg-primary" : "bg-primary/25",
            )}
          />
        ))}
      </div>
    </div>
  );
}
