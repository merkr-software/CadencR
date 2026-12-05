import { useEffect, type RefObject } from "react";
import { toast } from "sonner";
import { translateUi } from "@/lib/i18n/ui";
import { startSnowOverlay } from "@/lib/season/snow-overlay";

function reportOverlayError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  toast.error(
    translateUi("appearance.season.stopped", "Season snow stopped: {{message}}", { message }),
  );
}

/** Runs the falling-snow overlay on `canvasRef` while `active` is true. */
export function useSnowOverlay(
  canvasRef: RefObject<HTMLCanvasElement | null>,
  active: boolean,
): void {
  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    return startSnowOverlay(canvas, ctx, reportOverlayError);
  }, [active, canvasRef]);
}
