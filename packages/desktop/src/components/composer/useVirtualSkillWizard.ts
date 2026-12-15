import { useCallback, useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { useAgentCatalog } from "@/api/agentRuntime";
import { useListVirtualSkills, type VirtualSkillPayload } from "@/api/generated";
import { isSettingSaving } from "@/hooks/setting-persistence";
import { useEnabledOptInModesState } from "@/hooks/useEnabledOptInModes";
import { useSetting } from "@/hooks/useSetting";
import { apiErrorMessage } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import {
  applyVirtualSkillConfig,
  EMPTY_VIRTUAL_SKILL_CONFIG,
  hasVirtualSkillParameters,
  isEmptyVirtualSkillConfig,
  parseVirtualSkillConfig,
  reconcileVirtualSkillConfig,
  serializeVirtualSkillConfig,
  virtualSkillCommandOf,
  virtualSkillConfigSettingKey,
  type VirtualSkillAgentCatalogContext,
  type VirtualSkillConfig,
  type VirtualSkillConfigUpdate,
} from "@/lib/virtual-skill-config";
import { availableCatalogProviders } from "@/shared/models";

export type VirtualSkillWizardState =
  | { status: "none" }
  | { status: "loading"; command: string }
  | { status: "error"; command: string; error: unknown }
  | {
      status: "ready";
      skill: VirtualSkillPayload;
      config: VirtualSkillConfig;
      setConfig: (config: VirtualSkillConfigUpdate) => void;
      isSaving: boolean;
    };

export interface VirtualSkillWizard {
  state: VirtualSkillWizardState;
  /** True while the invoked skill's options are loading or being persisted. */
  isBusy: boolean;
  /** Synchronous check for send/queue/schedule handlers against same-tick saves. */
  isBusyNow: () => boolean;
  /** The outgoing prompt with the pinned configuration written into it. */
  decorate: (text: string) => string;
}

function useSkillPreferenceErrorToast(
  settingKey: string | null,
  command: string | undefined,
  settingError: unknown,
  parseError: string | null,
): void {
  const loadError = settingError
    ? apiErrorMessage(settingError, translateUi("errors.unknown", "Unknown error"))
    : parseError;
  useEffect(() => {
    if (!settingKey || !command || !loadError) return;
    // Every mounted composer with the same skill draft sees the same value;
    // a shared toast id collapses duplicates into one message.
    toast.error(
      translateUi(
        "conversation.composer.virtualSkillWizard.loadPreferencesFailed",
        "Could not load saved options for /{{command}}: {{error}}",
        { command, error: loadError },
      ),
      { id: settingKey },
    );
  }, [command, loadError, settingKey]);
}

function useSkillAgentValidation(enabled: boolean) {
  const agentCatalog = useAgentCatalog({ enabled, subscribed: enabled });
  const optInModes = useEnabledOptInModesState({ enabled });
  const rawProviders = enabled ? agentCatalog.data?.providers : undefined;
  const providers = useMemo(
    () => (rawProviders ? availableCatalogProviders(rawProviders) : undefined),
    [rawProviders],
  );
  const isLoading = enabled && (agentCatalog.isLoading || optInModes.isLoading);
  // Only reconcile against the catalog when a snapshot actually loaded: on an
  // initial catalog failure (`providers === undefined`), preserve the user's
  // saved agent options instead of stripping them on unrelated worktree edits.
  const context = useMemo<VirtualSkillAgentCatalogContext | undefined>(
    () =>
      enabled && !isLoading && providers !== undefined
        ? { providers, enabledOptInModesFor: optInModes.forProvider }
        : undefined,
    [enabled, isLoading, optInModes.forProvider, providers],
  );
  return { context, isLoading };
}

/**
 * The skill wizard of a composer: which configurable `/cadencr:*` skill the
 * draft invokes and what the user pinned for it. Each skill stores its own
 * workspace preference (`virtual_skill_config.<name>`), validated against the
 * live agent catalog and active permission modes, so switching conversations,
 * reloading, or running the skill again starts from the previously used
 * parameters.
 */
export function useVirtualSkillWizard(text: string): VirtualSkillWizard {
  const command = virtualSkillCommandOf(text);
  // Static and tiny: fetched once per app session, ahead of the first skill, so
  // typing `/cadencr:r…` never mounts a loading tray that a partial name drops.
  const catalog = useListVirtualSkills({ query: { staleTime: Infinity } });
  const skill = command ? catalog.data?.find((entry) => entry.command === command) : undefined;
  const configurable = skill && hasVirtualSkillParameters(skill) ? skill : undefined;
  const settingKey = configurable ? virtualSkillConfigSettingKey(configurable.command) : null;
  const setting = useSetting(settingKey ?? "", {
    enabled: settingKey != null,
    staleTime: Infinity,
  });
  const rawSetting = setting.error ? null : setting.value;
  const parsed = useMemo(() => parseVirtualSkillConfig(rawSetting), [rawSetting]);
  const agentValidation = useSkillAgentValidation(configurable?.parameters.agent === true);
  const config = useMemo(
    () =>
      configurable
        ? reconcileVirtualSkillConfig(configurable, parsed.config, agentValidation.context)
        : EMPTY_VIRTUAL_SKILL_CONFIG,
    [agentValidation.context, configurable, parsed.config],
  );

  useSkillPreferenceErrorToast(settingKey, configurable?.command, setting.error, parsed.error);

  const hasSavedTarget = configurable?.parameters.agent === true && parsed.config.target != null;
  const isLoadingConfig =
    configurable != null && (setting.isLoading || (hasSavedTarget && agentValidation.isLoading));

  // Read at send / queued-write time so callbacks stay stable.
  const latest = useRef({
    skill: configurable,
    config,
    settingKey,
    waiting: false,
    validation: agentValidation.context,
  });

  const { setValue } = setting;
  const setConfig = useCallback(
    (update: VirtualSkillConfigUpdate): void => {
      if (!configurable || !settingKey) return;
      // Compute from the confirmed setting as each write goes out and merge via
      // compare-and-swap so concurrent clients editing distinct fields keep both.
      void setValue(
        (confirmed) => {
          const parsedConfirmed = parseVirtualSkillConfig(confirmed);
          const validation = latest.current.validation;
          const current = reconcileVirtualSkillConfig(
            configurable,
            parsedConfirmed.config,
            validation,
          );
          const next = reconcileVirtualSkillConfig(configurable, update(current), validation);
          // Skip writing defaults when the key is genuinely unset (`null`),
          // while still letting an explicit default write repair an errored
          // (`undefined`) or malformed setting.
          if (confirmed === null && isEmptyVirtualSkillConfig(next)) return null;
          const serialized = serializeVirtualSkillConfig(next);
          return serialized === confirmed ? null : serialized;
        },
        { compareAndSwap: true },
      );
    },
    [configurable, setValue, settingKey],
  );

  const state = useMemo((): VirtualSkillWizardState => {
    if (command == null) return { status: "none" };
    if (catalog.isError) return { status: "error", command, error: catalog.error };
    if (catalog.isLoading) return { status: "loading", command };
    // `/cadencr:side` and unknown names are not in the catalog.
    if (!configurable) return { status: "none" };
    if (isLoadingConfig) return { status: "loading", command };
    return {
      status: "ready",
      skill: configurable,
      config,
      setConfig,
      isSaving: setting.isSaving,
    };
  }, [
    catalog.error,
    catalog.isError,
    catalog.isLoading,
    command,
    config,
    configurable,
    isLoadingConfig,
    setConfig,
    setting.isSaving,
  ]);

  const isBusy = state.status === "loading" || (state.status === "ready" && state.isSaving);
  latest.current = {
    skill: configurable,
    config,
    settingKey,
    waiting: state.status === "loading",
    validation: agentValidation.context,
  };

  const isBusyNow = useCallback((): boolean => {
    const { waiting, settingKey: key } = latest.current;
    return waiting || (key != null && isSettingSaving(key));
  }, []);
  const decorate = useCallback((outgoing: string): string => {
    const { skill: current, config: pinned } = latest.current;
    return current ? applyVirtualSkillConfig(outgoing, current, pinned) : outgoing;
  }, []);

  return useMemo(
    () => ({ state, isBusy, isBusyNow, decorate }),
    [decorate, isBusy, isBusyNow, state],
  );
}
