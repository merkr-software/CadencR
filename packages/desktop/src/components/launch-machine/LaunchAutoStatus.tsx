import { memo, type ReactElement } from "react";
import { AlertTriangle, Loader2, MonitorCogIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { chosenEntry, entryLine, exclusionsLine } from "@/lib/mesh/placement";
import { setLaunchTarget } from "@/stores/launch-machine-store";
import type { LaunchMachines } from "./useLaunchMachines";

/**
 * Under the launch sentence while Auto chooses: the machine and why
 * ("Auto · devbox-01 — has the project, less busy"), or why no machine can
 * take the conversation, with the machines to pick instead.
 */
export const LaunchAutoStatus = memo(function LaunchAutoStatus({
  featureId,
  machines,
}: {
  featureId: number;
  machines: LaunchMachines;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const { placement } = machines;
  switch (placement.status) {
    case "idle":
      return null;
    case "loading":
      return (
        <p role="status" data-launch-auto-status="loading" className={LINE}>
          <Loader2 className="mt-0.5 size-3 shrink-0 animate-spin" aria-hidden />
          {t("mesh.placement.choosing", "Choosing a machine…")}
        </p>
      );
    case "error":
      return (
        <div role="alert" data-launch-auto-status="error" className={LINE}>
          <AlertTriangle className="mt-0.5 size-3 shrink-0 text-(--acc-orange)" aria-hidden />
          <span className="min-w-0 flex-1">
            {apiErrorMessage(
              placement.error,
              t("mesh.placement.unavailable", "Couldn't ask which machine fits"),
            )}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-5 px-1.5 text-xs"
            onClick={placement.retry}
          >
            {t("common.retry", "Retry")}
          </Button>
        </div>
      );
    case "ready":
      break;
  }
  const entry = chosenEntry(placement.answer);
  if (entry) {
    const why = entryLine(entry, t);
    return (
      <p role="note" data-launch-auto-status="chosen" className={LINE}>
        <MonitorCogIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
        <span className="min-w-0">
          <span className="text-foreground/85">
            {t("mesh.placement.autoOn", "Auto · {{machine}}", { machine: entry.name })}
          </span>
          {why ? ` — ${why}` : null}
        </span>
      </p>
    );
  }
  const pickable = machines.choices.filter((choice) => choice.block === null);
  return (
    <div role="alert" data-launch-auto-status="blocked" className={`${LINE} flex-wrap`}>
      <AlertTriangle className="mt-0.5 size-3 shrink-0 text-(--acc-orange)" aria-hidden />
      <span className="min-w-0 flex-1">
        {t("mesh.placement.noEligibleWhy", "No machine can take this conversation: {{why}}.", {
          why: exclusionsLine(placement.answer, t),
        })}
      </span>
      {pickable.length > 0 ? (
        <span className="flex basis-full flex-wrap items-center gap-1 pl-4.5">
          <span>{t("mesh.placement.pickInstead", "Pick a machine:")}</span>
          {pickable.map((choice) => (
            <Button
              key={choice.nodeId}
              type="button"
              variant="outline"
              size="sm"
              className="h-5 px-1.5 text-xs"
              onClick={() => setLaunchTarget(featureId, { kind: "machine", nodeId: choice.nodeId })}
            >
              {choice.name}
            </Button>
          ))}
        </span>
      ) : null}
    </div>
  );
});

const LINE = "mx-3 mb-1 flex items-start gap-1.5 text-xs text-muted-foreground";
