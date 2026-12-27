import { useUiTranslation } from "@/lib/i18n/ui";
import { useEffect, useState } from "react";
import { activity as recordActivity } from "@/api/generated";
import { apiErrorMessage } from "@/lib/api-errors";

const ACTIVITY_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Local foreground activity only; the service deduplicates the monthly audience
 * event and the daily usage summary. `usageEnabled` starts over: a summary just
 * agreed to is sent now, not at the next hour.
 */
export function useTelemetryActivity(enabled: boolean, usageEnabled: boolean): string | null {
  const { t } = useUiTranslation();
  const [error, setError] = useState<{ failure: unknown } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let lastAttempt: number | null = null;
    const record = (): void => {
      if (document.visibilityState === "hidden") return;
      const now = Date.now();
      if (lastAttempt !== null && now - lastAttempt < ACTIVITY_INTERVAL_MS) return;
      lastAttempt = now;
      void recordActivity().then(
        () => {
          if (alive) setError(null);
        },
        (failure: unknown) => {
          if (alive) setError({ failure });
        },
      );
    };
    record();
    const interval = window.setInterval(record, ACTIVITY_INTERVAL_MS);
    window.addEventListener("focus", record);
    window.addEventListener("pointerdown", record);
    window.addEventListener("keydown", record);
    document.addEventListener("visibilitychange", record);
    return () => {
      alive = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", record);
      window.removeEventListener("pointerdown", record);
      window.removeEventListener("keydown", record);
      document.removeEventListener("visibilitychange", record);
    };
  }, [enabled, usageEnabled]);
  return enabled && error
    ? apiErrorMessage(
        error.failure,
        t("telemetry.activity.updateError", "Could not record today's activity."),
      )
    : null;
}
