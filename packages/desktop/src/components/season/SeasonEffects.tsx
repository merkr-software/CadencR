import { useMemo, useRef, type ReactElement } from "react";
import { SeasonGarland } from "@/components/season/SeasonGarland";
import { useSnowOverlay } from "@/components/season/useSnowOverlay";
import { useAnimationsEnabled } from "@/lib/animations/animations-setting";
import { seasonIntensityProfile } from "@/lib/season/season-intensity";
import { useSeasonIntensity, useSeasonMode } from "@/lib/season/season-setting";

/**
 * Holiday season overlay, mounted once from `RootOverlays` and active on every
 * theme when the `season_mode` workspace setting is on. Renders the light
 * garland plus a full-viewport canvas with falling snow that piles up on the
 * `[data-season-surface]` boxes (conversation rows, message bubbles, code and
 * tool blocks, tabs and the prompt box) and tumbles from box to box. A fast
 * scroll or a moving window triggers the snow-globe easter egg: every drift
 * is thrown into the air and settles back.
 *
 * The snowfall follows the `season_intensity` step, from a handful of flakes to
 * a wind-driven blizzard. The overlay reads it live, so the reglette above the
 * sidebar button changes the storm without a reload.
 *
 * When fluid animations are disabled (user setting or OS reduced-motion) the
 * falling-snow canvas is skipped entirely; the garland still renders but its
 * twinkle is frozen by the global `data-animations="off"` kill-switch.
 */
export function SeasonEffects(): ReactElement | null {
  const { enabled } = useSeasonMode();
  const { intensity } = useSeasonIntensity();
  const { enabled: animationsEnabled } = useAnimationsEnabled();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const profile = useMemo(() => seasonIntensityProfile(intensity), [intensity]);

  useSnowOverlay(canvasRef, enabled && animationsEnabled, profile);

  if (!enabled) return null;
  return (
    <>
      <SeasonGarland />
      {animationsEnabled && (
        <canvas ref={canvasRef} className="season-snow-canvas" aria-hidden="true" />
      )}
    </>
  );
}
