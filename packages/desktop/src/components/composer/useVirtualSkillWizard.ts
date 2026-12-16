import { useCallback, useContext, useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { useAgentCatalog } from "@/api/agentRuntime";
import type { VirtualSkillPayload } from "@/api/generated";
import { isSettingSaving } from "@/hooks/setting-persistence";
import { useEnabledOptInModesState } from "@/hooks/useEnabledOptInModes";
import { WorkspaceGitContext } from "@/hooks/useProjectGit";
import { useSetting } from "@/hooks/useSetting";
import { apiErrorMessage } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import {
  applyVirtualSkillConfig,
  EMPTY_VIRTUAL_SKILL_CONFIG,
  isEmptyVirtualSkillConfig,
  parseVirtualSkillConfig,
  reconcileVirtualSkillConfig,
  serializeVirtualSkillConfig,
  virtualSkillConfigSettingKey,
  type VirtualSkillAgentCatalogContext,
  type VirtualSkillConfig,
  type VirtualSkillConfigUpdate,
} from "@/lib/virtual-skill-config";
import { availableCatalogProviders } from "@/shared/models";

import { useSkillPlacement, type SkillNotice } from "./SkillPlacement";

export type VirtualSkillWizardState =
  | { status: "none" }
  | SkillNotice
  | {
      status: "ready";
      skill: VirtualSkillPayload;
      config: VirtualSkillConfig;
      setConfig: (config: VirtualSkillConfigUpdate) => void;
      isSaving: boolean;
    };

export interface VirtualSkillWizard {
  state: VirtualSkillWizardState;
  canSuggest: ((name: string) => boolean) | undefined;
  /** Sending waits for a valid skill configuration. */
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

function useSkillOptions(configurable: VirtualSkillPayload | undefined, projectOnly: boolean) {
  const settingKey = configurable ? virtualSkillConfigSettingKey(configurable.command) : null;
  const setting = useSetting(settingKey ?? "", {
    enabled: settingKey != null,
    staleTime: Infinity,
  });
  const rawSetting = setting.error ? null : setting.value;
  const parsed = useMemo(() => parseVirtualSkillConfig(rawSetting), [rawSetting]);
  const agentValidation = useSkillAgentValidation(configurable?.parameters.agent === true);
  const config = useMemo((): VirtualSkillConfig => {
    if (!configurable) return EMPTY_VIRTUAL_SKILL_CONFIG;
    const saved = reconcileVirtualSkillConfig(configurable, parsed.config, agentValidation.context);
    // Keep the workspace preference intact for Git projects.
    return projectOnly && configurable.parameters.worktrees.includes("project")
      ? { ...saved, worktree: "project" }
      : saved;
  }, [agentValidation.context, configurable, parsed.config, projectOnly]);

  useSkillPreferenceErrorToast(settingKey, configurable?.command, setting.error, parsed.error);

  const hasSavedTarget = configurable?.parameters.agent === true && parsed.config.target != null;
  const isLoadingConfig =
    configurable != null && (setting.isLoading || (hasSavedTarget && agentValidation.isLoading));

  return { settingKey, setting, config, agentValidation, isLoadingConfig };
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
  const { configurable, canSuggest, notice, projectOnly } = useSkillPlacement(
    text,
    useContext(WorkspaceGitContext),
  );
  const { settingKey, setting, config, agentValidation, isLoadingConfig } = useSkillOptions(
    configurable,
    projectOnly,
  );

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
    if (notice) return notice;
    if (!configurable) return { status: "none" };
    if (isLoadingConfig) return { status: "loading", command: configurable.command };
    return {
      status: "ready",
      skill: configurable,
      config,
      setConfig,
      isSaving: setting.isSaving,
    };
  }, [notice, config, configurable, isLoadingConfig, setConfig, setting.isSaving]);

  const waiting = state.status !== "none" && state.status !== "ready";
  const isBusy = waiting || (state.status === "ready" && state.isSaving);
  latest.current = {
    skill: configurable,
    config,
    settingKey,
    waiting,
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
    () => ({ state, canSuggest, isBusy, isBusyNow, decorate }),
    [decorate, isBusy, isBusyNow, state, canSuggest],
  );
}
