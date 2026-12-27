import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { LoaderCircle } from "lucide-react";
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
 * The reglette that picks how hard the season snow falls: five steps of
 * snowfall, each named for what the sky does, from a handful of flakes to a
 * Canadian blizzard.
 *
 * It renders in two places from one component: the panel that slides out above
 * the sidebar season button, and the Appearance settings row that keeps the
 * choice reachable without a pointer (`heading=false` drops the label the row
 * already carries).
 *
 * Two sources of truth meet here. The thumb follows the drag locally, because a
 * controlled slider fed only by the confirmed setting would sit still under the
 * pointer until the round trip landed. The write goes out on release rather
 * than per pixel, since each step is a workspace setting and a drag across all
 * five would otherwise queue five of them.
 */
/** The label above the track, the step's name, and the spinner of a write in flight. */
function SeasonIntensityHeader({
  label,
  name,
  heading,
  saving,
}: {
  label: string;
  name: string;
  heading: boolean;
  saving: boolean;
}): ReactElement {
  return (
    <div className={cn("flex items-baseline gap-2", heading && "justify-between")}>
      {heading ? (
        <span className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
          {label}
        </span>
      ) : null}
      <span className="flex min-w-0 items-center gap-1 text-[11px] font-medium text-foreground">
        {/* The season button's spinner watches the mode, not this write. */}
        {saving ? (
          <LoaderCircle
            className="size-3 shrink-0 animate-spin text-muted-foreground"
            aria-hidden
          />
        ) : null}
        <span className="truncate">{name}</span>
      </span>
    </div>
  );
}

export function SeasonIntensitySlider({
  heading = true,
  className,
}: {
  /** Shows the "Snowfall" label above the track. The settings row sets it itself. */
  heading?: boolean;
  className?: string;
}): ReactElement {
  const { t } = useUiTranslation();
  const { intensity, setIntensity, isLoading, isSaving } = useSeasonIntensity();
  const [draft, setDraft] = useState<SeasonIntensity>(intensity);
  const requested = useRef<SeasonIntensity | null>(null);
  const sliding = useRef(false);

  /**
   * Take the confirmed step unless a gesture is in flight. A confirmation that
   * lands mid-drag must not move the thumb under the pointer: Radix would then
   * compare equal values on release and drop the change. Outside a drag, the
   * backend has the last word, which is also what undoes a write it refused.
   */
  useEffect(() => {
    if (sliding.current) return;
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
    <div
      className={cn("flex flex-col gap-1.5", className ?? "w-48")}
      aria-busy={isSaving || undefined}
    >
      <SeasonIntensityHeader
        label={label}
        name={names[draft]}
        heading={heading}
        saving={isSaving}
      />
      <Slider
        min={MIN_SEASON_INTENSITY}
        max={MAX_SEASON_INTENSITY}
        step={1}
        value={[draft]}
        disabled={isLoading}
        thumbProps={{ "aria-label": label, "aria-valuetext": names[draft] }}
        // The gesture is tracked from the pointer and the keyboard rather than
        // from `onValueChange`: Radix reports a change *after* the commit, so a
        // change-driven flag would still be set when the confirmation lands.
        onPointerDown={() => {
          sliding.current = true;
        }}
        onPointerUp={() => {
          sliding.current = false;
        }}
        onPointerCancel={() => {
          sliding.current = false;
        }}
        onKeyDown={() => {
          sliding.current = true;
        }}
        onKeyUp={() => {
          sliding.current = false;
        }}
        onValueChange={([next]) => {
          if (next !== undefined) setDraft(clampSeasonIntensity(next));
        }}
        onValueCommit={([next]) => {
          sliding.current = false;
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
