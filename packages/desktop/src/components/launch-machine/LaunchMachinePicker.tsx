import { memo, type ReactElement } from "react";
import { CheckIcon, ChevronDownIcon, MonitorIcon, MonitorCogIcon } from "lucide-react";
import {
  AdaptiveMenu,
  AdaptiveMenuContent,
  AdaptiveMenuItem,
  AdaptiveMenuTrigger,
} from "@/components/PhoneSheetMenu";
import { WORKTREE_MANIFEST_SEGMENT } from "@/components/agent-session/meta-bar-chip-styles";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { canQueueFor, type LaunchMachineChoice } from "@/lib/mesh/launch-machine-choices";
import { entryLine } from "@/lib/mesh/placement";
import { isBrowserRemote } from "@/lib/remote/device-token";
import { cn } from "@/lib/utils";
import { setLaunchTarget } from "@/stores/launch-machine-store";
import { autoDetail, autoLabel } from "./launch-auto-text";
import type { LaunchMachines } from "./useLaunchMachines";

/**
 * The machine token of a new conversation's launch sentence ("Runs on
 * [machine] in [New worktree] …"): Auto first, then this machine and the
 * paired ones. Each machine says why Auto ranks it or leaves it out;
 * unreachable machines stay listed, disabled, with why. An offline machine
 * can be picked: the prompt then waits for it in the launch queue. Gone once the
 * first prompt is sent: a conversation's machine is fixed then.
 */
export const LaunchMachinePicker = memo(function LaunchMachinePicker({
  featureId,
  machines,
  onOpenChange,
}: {
  featureId: number;
  machines: LaunchMachines;
  /** The menu opened or closed: capabilities and Auto's ranking are read while it is open. */
  onOpenChange?: (open: boolean) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { choices, selected, busy, auto } = machines;
  const label = auto
    ? autoLabel(machines.placement, t)
    : (selected?.name ?? t("mesh.launch.thisMachine", "This machine"));
  return (
    <AdaptiveMenu onOpenChange={onOpenChange}>
      <AdaptiveMenuTrigger asChild disabled={busy}>
        <button
          type="button"
          data-launch-machine-picker
          data-launch-auto={auto ? "" : undefined}
          className={WORKTREE_MANIFEST_SEGMENT}
          aria-label={t("mesh.launch.pickerLabel", "Machine that runs the agent: {{machine}}", {
            machine: label,
          })}
        >
          {auto ? (
            <MonitorCogIcon className="size-3 shrink-0" aria-hidden />
          ) : (
            <MonitorIcon className="size-3 shrink-0" aria-hidden />
          )}
          <span className="max-w-[180px] truncate">{label}</span>
          <ChevronDownIcon className="size-3 shrink-0 opacity-70" aria-hidden />
        </button>
      </AdaptiveMenuTrigger>
      <AdaptiveMenuContent
        align="start"
        side="top"
        className="w-80"
        sheetTitle={t("mesh.launch.sheetTitle", "Machine that runs the agent")}
        sheetTitleVisible
      >
        <AdaptiveMenuItem
          aria-current={auto ? "true" : undefined}
          className="items-start gap-2"
          onSelect={() => setLaunchTarget(featureId, { kind: "auto" })}
        >
          <span data-launch-machine="auto" className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-medium">{t("mesh.placement.auto", "Auto")}</span>
            <span
              data-launch-auto-detail={machines.placement.status}
              className="text-xs leading-tight text-muted-foreground"
            >
              {autoDetail(machines.placement, t)}
            </span>
          </span>
          {auto ? <CheckIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden /> : null}
        </AdaptiveMenuItem>
        {choices.map((choice) => {
          const current = !auto && choice.nodeId === selected?.nodeId;
          return (
            <AdaptiveMenuItem
              key={choice.nodeId}
              disabled={choice.block !== null && !canQueueFor(choice)}
              aria-current={current ? "true" : undefined}
              className="items-start gap-2"
              onSelect={() =>
                setLaunchTarget(featureId, { kind: "machine", nodeId: choice.nodeId })
              }
            >
              <span data-launch-machine={choice.nodeId} className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium">{choice.name}</span>
                <ChoiceDetail choice={choice} t={t} />
              </span>
              {current ? <CheckIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden /> : null}
            </AdaptiveMenuItem>
          );
        })}
        {machines.capabilitiesError ? (
          <p role="status" className="px-2 py-1.5 text-xs text-muted-foreground">
            {t(
              "mesh.launch.capabilitiesFailed",
              "Couldn't read which agents each machine can run.",
            )}
          </p>
        ) : null}
      </AdaptiveMenuContent>
    </AdaptiveMenu>
  );
});

function ChoiceDetail({ choice, t }: { choice: LaunchMachineChoice; t: UiTranslator }) {
  const excluded = choice.block === null && choice.placement?.eligible === false;
  const warn = choice.block === null && (excluded || providerHint(choice, t) !== null);
  return (
    <span
      data-launch-machine-detail={
        choice.block ?? (excluded ? "excluded" : warn ? "provider" : "ok")
      }
      className={cn("text-xs leading-tight text-muted-foreground", warn && "text-(--acc-orange)")}
    >
      {choiceDetail(choice, t)}
    </span>
  );
}

/** The row's second line: why it is disabled, Auto's reasons or exclusion, a provider warning, or what it is. */
function choiceDetail(choice: LaunchMachineChoice, t: UiTranslator): string {
  switch (choice.block) {
    case "offline":
      return t("mesh.launch.offlineQueue", "Offline: your prompt waits here until it is back");
    case "unreachable":
      return t("mesh.launch.unreachable", "Can't be reached from here");
    case "no_origin":
      return t(
        "mesh.launch.noOrigin",
        "This project has no git remote, so it can't run on another machine",
      );
    case null:
      break;
  }
  const ranked = choice.placement ? entryLine(choice.placement, t) : "";
  if (ranked) return ranked;
  const hint = providerHint(choice, t);
  if (hint) return hint;
  if (!choice.isSelf) return t("mesh.launch.peer", "Paired machine");
  return isBrowserRemote()
    ? t("mesh.launch.servesPage", "Serves this page")
    : t("mesh.launch.thisMachine", "This machine");
}

/** The selected provider cannot run there as the machine last reported it, or null. */
export function providerHint(choice: LaunchMachineChoice, t: UiTranslator): string | null {
  const provider = choice.providerLabel ?? t("mesh.launch.theAgent", "The agent");
  if (choice.provider === "not_installed") {
    return t("mesh.launch.providerMissing", "{{provider}} is not installed there", { provider });
  }
  if (choice.provider === "signed_out") {
    return t("mesh.launch.providerSignedOut", "{{provider}} is not signed in there", {
      provider,
    });
  }
  return null;
}
