import { useEffect, useRef, type RefObject } from "react";
import { toast } from "sonner";
import { translateUi } from "@/lib/i18n/ui";
import { startSnowOverlay } from "@/lib/season/snow-overlay";
import type { SeasonIntensityProfile } from "@/lib/season/snow-types";

function reportOverlayError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  toast.error(
    translateUi("appearance.season.stopped", "Season snow stopped: {{message}}", { message }),
  );
}

/**
 * Runs the falling-snow overlay on `canvasRef` while `active` is true. The
 * intensity is read through a ref on every frame, so dragging the reglette
 * retunes the storm in place: the loop is never restarted by a step change.
 */
export function useSnowOverlay(
  canvasRef: RefObject<HTMLCanvasElement | null>,
  active: boolean,
  intensity: SeasonIntensityProfile,
): void {
  const intensityRef = useRef(intensity);
  useEffect(() => {
    intensityRef.current = intensity;
  }, [intensity]);

  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    return startSnowOverlay(canvas, ctx, {
      readIntensity: () => intensityRef.current,
      onError: reportOverlayError,
    });
  }, [active, canvasRef]);
}
