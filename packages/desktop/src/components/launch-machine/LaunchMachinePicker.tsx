import { memo, type ReactElement } from "react";
import { CheckIcon, ChevronDownIcon, MonitorIcon } from "lucide-react";
import {
  AdaptiveMenu,
  AdaptiveMenuContent,
  AdaptiveMenuItem,
  AdaptiveMenuTrigger,
} from "@/components/PhoneSheetMenu";
import { WORKTREE_MANIFEST_SEGMENT } from "@/components/agent-session/meta-bar-chip-styles";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import type { LaunchMachineChoice } from "@/lib/mesh/launch-machine-choices";
import { isBrowserRemote } from "@/lib/remote/device-token";
import { cn } from "@/lib/utils";
import { setLaunchTarget } from "@/stores/launch-machine-store";
import type { LaunchMachines } from "./useLaunchMachines";

/**
 * The machine token of a new conversation's launch sentence ("Runs on
 * [machine] in [New worktree] …"): this machine first, then the paired ones.
 * Offline or unreachable machines stay listed, disabled, with why. Gone once
 * the first prompt is sent: a conversation's machine is fixed then.
 */
export const LaunchMachinePicker = memo(function LaunchMachinePicker({
  featureId,
  machines,
  onOpenChange,
}: {
  featureId: number;
  machines: LaunchMachines;
  /** The menu opened or closed: the machines' capabilities are read while it is open. */
  onOpenChange?: (open: boolean) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { choices, selected, busy } = machines;
  const label = selected?.name ?? t("mesh.launch.thisMachine", "This machine");
  return (
    <AdaptiveMenu onOpenChange={onOpenChange}>
      <AdaptiveMenuTrigger asChild disabled={busy}>
        <button
          type="button"
          data-launch-machine-picker
          className={WORKTREE_MANIFEST_SEGMENT}
          aria-label={t("mesh.launch.pickerLabel", "Machine that runs the agent: {{machine}}", {
            machine: label,
          })}
        >
          <MonitorIcon className="size-3 shrink-0" aria-hidden />
          <span className="max-w-[160px] truncate">{label}</span>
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
        {choices.map((choice) => (
          <AdaptiveMenuItem
            key={choice.nodeId}
            disabled={choice.block !== null}
            aria-current={choice.nodeId === selected?.nodeId ? "true" : undefined}
            className="items-start gap-2"
            onSelect={() => setLaunchTarget(featureId, { kind: "machine", nodeId: choice.nodeId })}
          >
            <span data-launch-machine={choice.nodeId} className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm font-medium">{choice.name}</span>
              <ChoiceDetail choice={choice} t={t} />
            </span>
            {choice.nodeId === selected?.nodeId ? (
              <CheckIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            ) : null}
          </AdaptiveMenuItem>
        ))}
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
  const detail = choiceDetail(choice, t);
  const warn = choice.block === null && providerHint(choice, t) !== null;
  return (
    <span
      data-launch-machine-detail={choice.block ?? (warn ? "provider" : "ok")}
      className={cn("text-xs leading-tight text-muted-foreground", warn && "text-(--acc-orange)")}
    >
      {detail}
    </span>
  );
}

/** The row's second line: why it is disabled, a provider warning, or what it is. */
function choiceDetail(choice: LaunchMachineChoice, t: UiTranslator): string {
  switch (choice.block) {
    case "offline":
      return t("mesh.launch.offline", "Offline");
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
