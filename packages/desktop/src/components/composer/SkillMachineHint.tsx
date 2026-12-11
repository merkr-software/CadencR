import type { ReactElement } from "react";
import { autoDetail } from "@/components/launch-machine/launch-auto-text";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import { chosenEntry, exclusionsLineOf } from "@/lib/mesh/placement";
import { AUTO_MACHINE } from "@/lib/virtual-skill-config";
import type {
  SkillMachineOption,
  SkillMachineProviderGap,
  SkillMachineUnavailable,
} from "@/lib/virtual-skill-machines";
import type { SkillMachines } from "./useSkillMachines";

/**
 * One line under the strip once a machine other than this one is chosen: with
 * Auto, the machine it chooses and why (before Send); otherwise the pinned
 * provider would not run there. A workflow that waits on the reply reads it
 * itself.
 */
export function SkillMachineHint({
  machines,
  value,
  awaitsReply,
}: {
  machines: SkillMachines;
  value: string | undefined;
  awaitsReply: boolean;
}): ReactElement | null {
  const { t } = useUiTranslation();
  if (value === undefined || machines.status !== "ready") return null;
  if (value === AUTO_MACHINE) {
    const { placement } = machines;
    const chosen = placement.status === "ready" ? chosenEntry(placement.answer) : undefined;
    const blocked = placement.status === "ready" && !chosen;
    return (
      <div className="flex flex-col gap-0.5 pl-6 text-[11px] leading-[1.5]">
        <p
          data-skill-auto={placement.status}
          className={blocked ? "text-[var(--acc-yellow)]" : "text-muted-foreground"}
          role="status"
        >
          {t("conversation.composer.virtualSkillMachine.autoChooses", "Auto: {{choice}}", {
            choice: autoDetail(placement, t),
          })}
        </p>
        {awaitsReply && chosen && !chosen.is_self && (
          <ReplyStaysThere machine={chosen.name} t={t} />
        )}
      </div>
    );
  }
  const option = machines.options.find((entry) => entry.id === value);
  const machine = option?.name ?? value;
  const warning = selectedMachineWarning(t, option, machine);
  if (!warning && !awaitsReply) return null;
  return (
    <div className="flex flex-col gap-0.5 pl-6 text-[11px] leading-[1.5]">
      {warning && (
        <p className="text-[var(--acc-yellow)]" role="status">
          {warning}
        </p>
      )}
      {awaitsReply && <ReplyStaysThere machine={machine} t={t} />}
    </div>
  );
}

function ReplyStaysThere({ machine, t }: { machine: string; t: UiTranslator }): ReactElement {
  return (
    <p className="text-muted-foreground">
      {t(
        "conversation.composer.virtualSkillMachine.replyStaysThere",
        "The reply does not come back from {{machine}} by itself: the agent reads it there before reporting.",
        { machine },
      )}
    </p>
  );
}

/** Why the chosen machine would not run the session as configured, if it would not. */
function selectedMachineWarning(
  t: UiTranslator,
  option: SkillMachineOption | undefined,
  machine: string,
): string | null {
  if (!option) {
    return t(
      "conversation.composer.virtualSkillMachine.notInMesh",
      "{{machine}} is no longer one of your machines.",
      { machine },
    );
  }
  const status = machineStatus(t, option);
  if (status && !option.isSelf) {
    return t(
      "conversation.composer.virtualSkillMachine.cannotTakeIt",
      "{{machine}} cannot take the session right now ({{status}}).",
      { machine, status },
    );
  }
  return option.providerGap ? providerGapOn(t, option.providerGap, machine) : null;
}

/** Why a machine cannot take the session: Auto's exclusions, else what the mesh says. */
export function machineStatus(t: UiTranslator, option: SkillMachineOption): string | null {
  if (option.exclusions.length > 0) return exclusionsLineOf(option.exclusions, t);
  return option.unavailable ? unavailableLabel(t, option.unavailable) : null;
}

export function unavailableLabel(t: UiTranslator, reason: SkillMachineUnavailable) {
  switch (reason) {
    case "offline":
      return t("conversation.composer.virtualSkillMachine.offline", "offline");
    case "unpaired":
      return t("conversation.composer.virtualSkillMachine.unpaired", "not paired");
    case "cannotRun":
      return t("conversation.composer.virtualSkillMachine.cannotRun", "cannot run sessions");
  }
}

export function providerGapLabel(t: UiTranslator, gap: SkillMachineProviderGap): string {
  return gap.reason === "notInstalled"
    ? t("conversation.composer.virtualSkillMachine.providerMissing", "{{provider}} not installed", {
        provider: gap.label,
      })
    : t("conversation.composer.virtualSkillMachine.providerSignedOut", "{{provider}} signed out", {
        provider: gap.label,
      });
}

function providerGapOn(t: UiTranslator, gap: SkillMachineProviderGap, machine: string): string {
  return gap.reason === "notInstalled"
    ? t(
        "conversation.composer.virtualSkillMachine.providerMissingOn",
        "{{provider}} is not installed on {{machine}}.",
        { provider: gap.label, machine },
      )
    : t(
        "conversation.composer.virtualSkillMachine.providerSignedOutOn",
        "{{provider}} is signed out on {{machine}}.",
        { provider: gap.label, machine },
      );
}
