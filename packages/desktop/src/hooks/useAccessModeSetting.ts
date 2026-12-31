import { translateUi } from "@/lib/i18n/ui";
import { useCallback, useMemo } from "react";
import { useGetWorkspaceSetting } from "@/api/generated";
import { useSettingWriter } from "@/hooks/useSetting";
import type { ProviderAccessModeConfig } from "@/lib/provider-access-modes";
import { parseAccessMode, type AccessMode } from "@/types/access-mode";
import { toast } from "@/lib/toast";

interface UseAccessModeSettingResult {
  globalAccessMode: AccessMode;
  isError: boolean;
  isLoading: boolean;
  isPending: boolean;
  providerLabel: string | null;
  handleAccessModeChange: (mode: AccessMode) => void;
}

/** Use the caller's workspace controls, including when another tab publishes its catalog. */
export function useAccessModeSetting(
  config: ProviderAccessModeConfig | null,
): UseAccessModeSettingResult {
  const settingKey = config?.settingKey ?? "codex_permission_mode";
  const setting = useGetWorkspaceSetting(settingKey, { query: { enabled: config != null } });
  const { setValue, isSaving: isPending } = useSettingWriter(settingKey);
  const globalAccessMode = parseAccessMode(setting.data?.value);
  const providerLabel = config?.providerLabel ?? null;
  const handleAccessModeChange = useCallback(
    (mode: AccessMode): void => {
      if (!providerLabel || mode === globalAccessMode) return;
      void setValue(mode).then((saved) => {
        if (saved)
          toast.success(
            translateUi(
              "settings.providers.useAccessModeSetting.updated",
              "{{provider}} access default updated",
              { provider: providerLabel },
            ),
          );
      });
    },
    [globalAccessMode, providerLabel, setValue],
  );
  return useMemo(
    () => ({
      globalAccessMode,
      isError: setting.isError,
      isLoading: setting.isLoading,
      isPending,
      providerLabel,
      handleAccessModeChange,
    }),
    [
      globalAccessMode,
      handleAccessModeChange,
      isPending,
      providerLabel,
      setting.isError,
      setting.isLoading,
    ],
  );
}
