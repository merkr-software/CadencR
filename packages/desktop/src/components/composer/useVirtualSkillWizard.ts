import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAgentCatalog } from "@/api/agentRuntime";
import type { VirtualSkillPayload } from "@/api/generated";
import { isSettingSaving } from "@/hooks/setting-persistence";
import { useEnabledOptInModesState } from "@/hooks/useEnabledOptInModes";
import { WorkspaceGitContext } from "@/hooks/useProjectGit";
import { useSetting } from "@/hooks/useSetting";
import { apiErrorMessage } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import { executingMachine, sharedLaunchPlan } from "@/lib/mesh/launch-plan";
import {
  applyVirtualSkillConfig,
  AUTO_MACHINE,
  EMPTY_VIRTUAL_SKILL_CONFIG,
  offersVirtualSkillMachine,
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
import { useMachineRegistryStore } from "@/stores/machine-registry-store";
import { remoteSessionNode } from "@/stores/ws-session-targets";
import { resolveSkillMachine, type SkillPlacementContext } from "./resolve-skill-machine";
import { useSkillPlacement, type SkillNotice } from "./SkillPlacement";
import { useSkillAway, withSkillAway, type SkillAway } from "./useSkillAway";

export type VirtualSkillWizardState =
  | { status: "none" }
  | SkillNotice
  | {
      status: "ready";
      skill: VirtualSkillPayload;
      config: VirtualSkillConfig;
      setConfig: (config: VirtualSkillConfigUpdate) => void;
      isSaving: boolean;
      /** What Auto needs; Auto is offered only with a project. */
      placement: SkillPlacementContext;
    };

export interface VirtualSkillWizard {
  state: VirtualSkillWizardState;
  canSuggest: ((name: string) => boolean) | undefined;
  /** Sending waits for a valid skill configuration. */
  isBusy: boolean;
  /** Synchronous check for send/queue/schedule handlers against same-tick saves. */
  isBusyNow: () => boolean;
  /**
   * The outgoing prompt with the pinned configuration written into it. With
   * Auto it asks for a machine first, so it returns a promise that rejects
   * (after telling why) when none fits; otherwise it answers at once.
   */
  decorate: (text: string) => string | Promise<string>;
  /**
   * The prompt to schedule with the pinned configuration written into it:
   * Auto stays `--machine=auto`, resolved by the service at each run.
   */
  decorateScheduled: (text: string) => string;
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

type SkillOptions = ReturnType<typeof useSkillOptions>;

/**
 * Applies an update to the saved preference (this machine's choices, as each
 * write goes out) and to where this composer places the session (`SkillAway`).
 */
function useSkillConfigUpdate(
  configurable: VirtualSkillPayload | undefined,
  { settingKey, setting, config, agentValidation }: SkillOptions,
  { away, setAway }: ReturnType<typeof useSkillAway>,
): (update: VirtualSkillConfigUpdate) => void {
  const latest = useRef({ saved: config, away, validation: agentValidation.context });
  latest.current = { saved: config, away, validation: agentValidation.context };
  const { setValue } = setting;
  return useCallback(
    (update: VirtualSkillConfigUpdate): void => {
      if (!configurable || !settingKey) return;
      const before = latest.current.away;
      const next = update(withSkillAway(latest.current.saved, before));
      const after: SkillAway | null = next.machine
        ? { machine: next.machine, worktree: next.worktree }
        : null;
      if (before || after) {
        // Two updates of one tick build on each other, before any render.
        latest.current.away = after;
        setAway(after);
      }
      // Compute from the confirmed setting as each write goes out and merge via
      // compare-and-swap so concurrent clients editing distinct fields keep both.
      void setValue(
        (confirmed) => {
          const parsedConfirmed = parseVirtualSkillConfig(confirmed);
          const { validation } = latest.current;
          const current = reconcileVirtualSkillConfig(
            configurable,
            parsedConfirmed.config,
            validation,
          );
          const updated = update(withSkillAway(current, before));
          const serialized = serializeVirtualSkillConfig(
            reconcileVirtualSkillConfig(
              configurable,
              // A placement elsewhere is this composer's: the saved one is for this machine.
              before || after
                ? { ...updated, machine: undefined, worktree: current.worktree }
                : updated,
              validation,
            ),
          );
          const unchanged = serialized === serializeVirtualSkillConfig(current);
          // Moving the session saves nothing by itself.
          if ((before || after) && unchanged) return null;
          // Skip writing defaults when the key is genuinely unset (`null`),
          // while still letting an explicit default write repair an errored
          // (`undefined`) or malformed setting.
          if (confirmed === null && serialized === EMPTY_SERIALIZED) return null;
          return serialized === confirmed ? null : serialized;
        },
        { compareAndSwap: true },
      );
    },
    [configurable, setAway, setValue, settingKey],
  );
}

const EMPTY_SERIALIZED = serializeVirtualSkillConfig(EMPTY_VIRTUAL_SKILL_CONFIG);

interface DecorateInput {
  skill: VirtualSkillPayload;
  config: VirtualSkillConfig;
  placement: SkillPlacementContext & { wsSessionId?: string };
}

/** The flags written for the machine that will read the prompt. */
function decorateForSend(
  queryClient: QueryClient,
  outgoing: string,
  { skill, config, placement }: DecorateInput,
): string | Promise<string> {
  if (virtualSkillCommandOf(outgoing) !== skill.command) return outgoing;
  // The conversation itself may start on another machine (its plan, shared
  // with the send) or live there (a remote conversation): that machine
  // reads the flags.
  const sessionId = offersVirtualSkillMachine(skill) ? placement.wsSessionId : undefined;
  const plan = sessionId ? sharedLaunchPlan(sessionId) : null;
  const host = sessionId ? remoteSessionNode(sessionId) : null;
  if (!plan && host === null && config.machine !== AUTO_MACHINE) {
    return applyVirtualSkillConfig(outgoing, skill, config);
  }
  return (async () => {
    const executing = (plan ? executingMachine(await plan) : null) ?? host;
    const { selfId } = useMachineRegistryStore.getState();
    const resolved = await resolveSkillMachine(queryClient, skill, config, {
      ...placement,
      executing,
      selfId,
    });
    return applyVirtualSkillConfig(outgoing, skill, resolved);
  })();
}

/**
 * The skill wizard of a composer: which configurable `/cadencr:*` skill the
 * draft invokes and what the user pinned for it. Each skill stores its own
 * workspace preference (`virtual_skill_config.<name>`), validated against the
 * live agent catalog and active permission modes, so switching conversations,
 * reloading, or running the skill again starts from the previously used
 * parameters. Another machine (`SkillAway`) is kept for this composer only.
 */
export function useVirtualSkillWizard(
  text: string,
  placement: SkillPlacementContext & { wsSessionId?: string } = {},
): VirtualSkillWizard {
  const queryClient = useQueryClient();
  const { configurable, canSuggest, notice, projectOnly } = useSkillPlacement(
    text,
    useContext(WorkspaceGitContext),
  );
  const options = useSkillOptions(configurable, projectOnly);
  const { settingKey, setting, isLoadingConfig } = options;
  // A folder without Git has no branch another machine could fetch.
  const skillAway = useSkillAway(projectOnly ? undefined : configurable);
  const config = useMemo(
    () => withSkillAway(options.config, skillAway.away),
    [options.config, skillAway.away],
  );
  const setConfig = useSkillConfigUpdate(configurable, options, skillAway);
  const { projectId, providerId } = placement;
  const placementContext = useMemo(() => ({ projectId, providerId }), [projectId, providerId]);

  const state = useMemo((): VirtualSkillWizardState => {
    if (notice) return notice;
    // `/cadencr:side` and unknown names are not in the catalog.
    if (!configurable) return { status: "none" };
    if (isLoadingConfig) return { status: "loading", command: configurable.command };
    return {
      status: "ready",
      skill: configurable,
      config,
      setConfig,
      isSaving: setting.isSaving,
      placement: placementContext,
    };
  }, [
    notice,
    config,
    configurable,
    isLoadingConfig,
    placementContext,
    setConfig,
    setting.isSaving,
  ]);

  const waiting = state.status !== "none" && state.status !== "ready";
  const isBusy = waiting || (state.status === "ready" && state.isSaving);
  // Read at send / queued-write time so callbacks stay stable.
  const latest = useRef({ skill: configurable, config, placement, settingKey, waiting });
  latest.current = { skill: configurable, config, placement, settingKey, waiting };

  const isBusyNow = useCallback((): boolean => {
    const { waiting, settingKey: key } = latest.current;
    return waiting || (key != null && isSettingSaving(key));
  }, []);
  const decorate = useCallback(
    (outgoing: string): string | Promise<string> => {
      const { skill, config: pinned, placement: context } = latest.current;
      if (!skill) return outgoing;
      return decorateForSend(queryClient, outgoing, { skill, config: pinned, placement: context });
    },
    [queryClient],
  );
  const decorateScheduled = useCallback((outgoing: string): string => {
    const { skill, config: pinned } = latest.current;
    return skill ? applyVirtualSkillConfig(outgoing, skill, pinned, { scheduled: true }) : outgoing;
  }, []);

  return useMemo(
    () => ({ state, canSuggest, isBusy, isBusyNow, decorate, decorateScheduled }),
    [decorate, decorateScheduled, isBusy, isBusyNow, state, canSuggest],
  );
}
