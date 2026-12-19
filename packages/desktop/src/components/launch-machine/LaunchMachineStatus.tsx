import { memo, type ReactElement } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { CloneErrorCard } from "@/components/CloneErrorCard";
import { CloneProgressPanel } from "@/components/CloneProgressPanel";
import { useComposerContext } from "@/components/composer/ComposerContext";
import { Button } from "@/components/ui/button";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { cancelLaunch } from "@/lib/mesh/launch-on-machine";
import type { StartPhase } from "@/lib/mesh/start-on-machine";
import { useLaunchMachineStore, type LaunchStart } from "@/stores/launch-machine-store";
import { LaunchAutoStatus } from "./LaunchAutoStatus";
import { providerHint } from "./LaunchMachinePicker";
import type { LaunchMachines } from "./useLaunchMachines";

/**
 * Under the launch sentence: the start on another machine as it runs (the
 * clone's progress, Cancel), why it failed (Retry sends the draft again), or
 * a warning that the selected agent cannot run on the picked machine; with
 * Auto, the machine it chooses and why.
 */
export const LaunchMachineStatus = memo(function LaunchMachineStatus({
  featureId,
  machines,
}: {
  featureId: number;
  machines: LaunchMachines;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const start = useLaunchMachineStore((state) => state.starts[featureId]);
  if (start) return <StartState featureId={featureId} start={start} />;
  if (machines.auto) return <LaunchAutoStatus featureId={featureId} machines={machines} />;
  const selected = machines.selected;
  const hint = selected && !selected.isSelf ? providerHint(selected, t) : null;
  if (!hint) return null;
  return (
    <p
      role="note"
      data-launch-provider-hint
      className="mx-3 mb-1 flex items-start gap-1.5 text-xs text-muted-foreground"
    >
      <AlertTriangle className="mt-0.5 size-3 shrink-0 text-(--acc-orange)" aria-hidden />
      {t("mesh.launch.providerHint", "{{hint}}. The first prompt may fail on {{machine}}.", {
        hint,
        machine: selected?.name ?? "",
      })}
    </p>
  );
});

function StartState({ featureId, start }: { featureId: number; start: LaunchStart }) {
  const { t } = useUiTranslation();
  const composer = useComposerContext();
  if (start.status === "failed") {
    return (
      <div className="mx-3 mb-2" data-launch-start="failed">
        <CloneErrorCard
          error={start.error}
          host={start.host}
          text={start.text}
          onRetry={composer.submit}
        />
      </div>
    );
  }
  const { phase } = start;
  return (
    <div
      className="mx-3 mb-2 flex flex-col gap-2"
      data-launch-start={phase.kind}
      aria-live="polite"
    >
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="flex min-w-0 items-center gap-1.5">
          <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden />
          <span className="truncate">{phaseLabel(phase, start.machineName, t)}</span>
        </span>
        {/* Once the conversation is being created there, it goes on to its end. */}
        {phase.kind === "creating" || phase.kind === "opening" ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            disabled={start.cancelling}
            onClick={() => void cancelLaunch(featureId)}
          >
            {start.cancelling ? <Loader2 className="animate-spin" aria-hidden /> : null}
            {start.cancelling
              ? t("project.clone.cancelling", "Cancelling…")
              : t("common.cancel", "Cancel")}
          </Button>
        )}
      </div>
      {phase.kind === "cloning" ? (
        <CloneProgressPanel
          progress={phase.job.progress}
          destination={phase.job.destination}
          trackingLost={phase.trackingLost}
        />
      ) : null}
    </div>
  );
}

function phaseLabel(phase: StartPhase, machine: string, t: UiTranslator): string {
  switch (phase.kind) {
    case "finding":
      return t("mesh.start.finding", "Looking for this project on {{machine}}…", { machine });
    case "exporting":
      return t("mesh.start.exporting", "Reading this project's settings…");
    case "cloning":
      return t("mesh.start.cloning", "Cloning the project on {{machine}}…", { machine });
    case "creating":
      return t("mesh.start.creating", "Starting the conversation on {{machine}}…", { machine });
    case "opening":
      return t("mesh.start.opening", "Opening the conversation on {{machine}}…", { machine });
  }
}
