import type { UiTranslator } from "@/lib/i18n/ui";
import { findProviderMode } from "@/lib/provider-modes";
import type { PermissionMode } from "@/types/permission-mode";
import type { RuntimeProviderModeOption } from "@/api/agentRuntime";

interface ModeOnModel {
  providerId: string | null | undefined;
  permissionMode: PermissionMode | undefined;
  providerModes: readonly RuntimeProviderModeOption[] | undefined;
  /** False when the model can't run an auto mode; unknown counts as able. */
  modelSupportsAutoMode: boolean | undefined;
}

/** Why the active mode won't hold with this model, or null when it will. */
export function modeIncompatibleReason(
  { providerId, permissionMode, providerModes, modelSupportsAutoMode }: ModeOnModel,
  t: UiTranslator,
): string | null {
  if (modelSupportsAutoMode !== false || !permissionMode) return null;
  const mode = findProviderMode(providerId, permissionMode, providerModes);
  if (mode?.risk !== "auto") return null;
  return t(
    "conversation.stream.agentSessionComposer.thisModelCanTRunSoThe",
    "This model can't run {{mode}}, so the session falls back to accepting edits only. Pick a model that supports it, or another mode.",
    { mode: mode.label },
  );
}
