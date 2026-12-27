import { Loader2, WifiOff } from "lucide-react";
import type { CloneProgress } from "@/api/generated";
import { ProgressBar } from "@/components/ui/progress-bar";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cloneOverallPercent, cloneStageLabel, cloneTransferLabel } from "@/lib/project-clone";

/** A running clone: its stage, transfer, progress bar and destination. */
export function CloneProgressPanel({
  progress,
  destination,
  trackingLost,
}: {
  progress: CloneProgress;
  destination: string;
  trackingLost: boolean;
}) {
  const { t } = useUiTranslation();
  const percent = cloneOverallPercent(progress);
  const transfer = cloneTransferLabel(progress, t);
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border p-3" aria-live="polite">
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="flex items-center gap-1.5 text-foreground">
          {percent === null ? <Loader2 className="size-3 animate-spin" aria-hidden /> : null}
          {cloneStageLabel(progress)}
        </span>
        {transfer ? (
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
            {transfer}
          </span>
        ) : null}
      </div>
      {percent === null ? null : (
        <ProgressBar
          completed={percent}
          total={100}
          showCount={false}
          indicatorClassName="bg-primary"
          aria-label={t("project.clone.progress", "Clone progress")}
        />
      )}
      <p className="truncate font-mono text-[11px] text-muted-foreground" title={destination}>
        {destination}
      </p>
      {trackingLost ? (
        <p role="status" className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <WifiOff className="mt-0.5 size-3 shrink-0" aria-hidden />
          {t(
            "project.clone.trackingLost",
            "Cadencr cannot reach this clone right now and keeps trying. The clone goes on; you can close this window.",
          )}
        </p>
      ) : null}
    </div>
  );
}
