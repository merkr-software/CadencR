import { useState, type ReactElement } from "react";
import type { ScheduleTarget } from "@/api/generated";
import { ModelMetaChip } from "@/components/agent-session/ModelMetaChip";
import { useUiTranslation } from "@/lib/i18n/ui";
import { getProviderMetadata } from "@/lib/providers";
import { runsOnAnotherMachine } from "@/lib/schedules/machine";
import { supportedThinkingEffortLevels } from "@/shared/thinking-effort";
import type { ScheduleRuntime } from "./useScheduleRuntime";

export interface ScheduleChipProps {
  target: ScheduleTarget;
  onChange: (next: ScheduleTarget) => void;
  runtime: ScheduleRuntime;
}

/**
 * The session composer's model chip, driven from the schedule target.
 *
 * The agent segment is read-only for a `conversation` target — that thread is
 * already bound to its agent — but the model never is: a nightly recap may run
 * a cheap model in a conversation the user drives with an expensive one.
 */
export function ScheduleModelChip({ target, onChange, runtime }: ScheduleChipProps): ReactElement {
  const [open, setOpen] = useState(false);
  const { t } = useUiTranslation();
  const providerLabel = getProviderMetadata(runtime.providerId, runtime.provider?.label)?.label;
  const unpinned = runsOnAnotherMachine(target)
    ? {
        providerId: runtime.providerId,
        label:
          runtime.modelId ??
          (providerLabel
            ? t("schedules.instruments.autoModel", "{{provider}} · Model at run time", {
                provider: providerLabel,
              })
            : t("schedules.instruments.machineModel", "Machine default model")),
      }
    : undefined;

  return (
    <ModelMetaChip
      variant="instrument"
      // The model and effort shortcuts drive the session, never this editor.
      showShortcuts={false}
      open={open}
      onOpenChange={setOpen}
      // No loading label: the instrument row doesn't mount until `isResolving`
      // clears, and the catalog is one of the layers that gates it. The label
      // itself derives from the catalog via the selection pair.
      selection={
        runtime.providerId != null && runtime.modelId != null
          ? { providerId: runtime.providerId, modelId: runtime.modelId }
          : null
      }
      unpinned={unpinned}
      pickerProviders={runtime.pickerProviders}
      // Provider and model are written together from the one selection the
      // picker reports — a separate provider callback would race it.
      canChangeProvider={false}
      onModelChange={(pickedProvider, pickedModel) =>
        onChange({
          ...target,
          // The provider never rides along on a conversation target: the
          // backend drops it, and the picker only offers the one it is on.
          provider: target.kind === "conversation" ? undefined : pickedProvider,
          model: pickedModel,
          // Effort levels are per-model; the old one may not exist here.
          thinking_level: undefined,
        })
      }
      currentThinkingEffort={runtime.thinkingLevel}
      supportedThinkingEfforts={supportedThinkingEffortLevels(runtime.model)}
      onThinkingEffortChange={(effort) =>
        onChange({ ...target, thinking_level: effort ?? undefined })
      }
    />
  );
}
