import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useQueryErrorToast } from "@/hooks/useQueryErrorToast";
import type { UiTranslator } from "@/lib/i18n/ui";
import {
  useAgentCatalog,
  type RuntimeProviderAccessModeOption,
  type RuntimeProviderModeOption,
} from "@/api/agentRuntime";
import type { SettingValueResponse } from "@/api/generated";
import { useAgentProfileSelection } from "@/components/agent-session/useAgentProfileSelection";
import { useAgentSessionModelState } from "@/components/agent-session/useAgentSessionModelState";
import type { SessionConfigControls } from "@/components/agent-session/types";
import { applyThinkingEffort } from "@/components/sessionThinkingEffort";
import { changeFastMode, handleModelChange } from "@/components/WebSocketSessionAgentTab";
import {
  usePermissionModeSet,
  usePermissionModeToggle,
} from "@/components/WebSocketSessionPermissionMode";
import { modesForProvider } from "@/hooks/useEnabledOptInModes";
import { useLatestRef } from "@/hooks/useLatestRef";
import { useSessionCommandPending } from "@/hooks/useSessionCommandPending";
import { useSessionConfigLoader } from "@/hooks/useSessionConfigLoader";
import type { useWebSocketSessionControls } from "@/hooks/useWebSocketSession";
import { isNotFound, toastError } from "@/lib/api-errors";
import { restrictPermissionModesToSession } from "@/lib/host-rendered-config-options";
import { translateUi } from "@/lib/i18n/ui";
import { requireMachineClient } from "@/lib/mesh/machine-registry";
import { CLAUDE_BYPASS_PERMISSIONS_SETTING_KEY } from "@/shared/permission-mode-settings";
import { FAST_MODE_COMMAND_KINDS } from "@/stores/ws-session-commands";

type Controls = ReturnType<typeof useWebSocketSessionControls>;
const NO_MODES: readonly RuntimeProviderModeOption[] = [];
const NO_ACCESS_MODES: readonly RuntimeProviderAccessModeOption[] = [];

function bypassSettingErrorLabel(t: UiTranslator): string {
  return t(
    "mesh.conversation.bypassSettingUnread",
    "Couldn't read that machine's permission settings, so its bypass mode is not offered",
  );
}

/**
 * The opt-in modes the machine's own settings unlock (its bypass setting),
 * not this machine's: the agent runs there.
 */
function useMachineOptInModes(nodeId: string, providerId: string, enabled: boolean) {
  const setting = useQuery({
    queryKey: ["mesh", nodeId, "workspace-setting", CLAUDE_BYPASS_PERMISSIONS_SETTING_KEY],
    queryFn: async () => {
      try {
        return await requireMachineClient(nodeId).get<SettingValueResponse>(
          `/api/workspace/settings/${CLAUDE_BYPASS_PERMISSIONS_SETTING_KEY}`,
        );
      } catch (error) {
        // Never set there: the same as off.
        if (isNotFound(error)) return null;
        throw error;
      }
    },
    enabled,
  });
  // Unread, the bypass mode stays out of the toggle: say why.
  useQueryErrorToast(setting, bypassSettingErrorLabel, `mesh-bypass-setting-${nodeId}`);
  const bypassEnabled = setting.data?.value === "true";
  return useMemo(() => modesForProvider(providerId, bypassEnabled), [bypassEnabled, providerId]);
}

/** The ACP session options the machine reports for this session (host-rendered config). */
function useRemoteSessionConfig(controls: Controls): SessionConfigControls | undefined {
  useSessionConfigLoader(controls);
  return useMemo<SessionConfigControls | undefined>(
    () =>
      controls.runtimeConfigReady || controls.runtimeSessionId
        ? {
            config: controls.sessionConfig,
            loading: controls.sessionConfigLoading,
            supported: controls.sessionConfigSupported,
            error: controls.sessionConfigError,
            pendingId: controls.pendingSessionConfigId,
            onRefresh: controls.requestSessionConfig,
            onChange: controls.setSessionConfigOption,
          }
        : undefined,
    [
      controls.pendingSessionConfigId,
      controls.requestSessionConfig,
      controls.runtimeConfigReady,
      controls.runtimeSessionId,
      controls.sessionConfig,
      controls.sessionConfigError,
      controls.sessionConfigLoading,
      controls.sessionConfigSupported,
      controls.setSessionConfigOption,
    ],
  );
}

/**
 * Model, effort and Fast mode changes, through the session's command queue
 * on its machine like this machine's (`handleModelChange`, …). Read the
 * controls at call time: they change with every streamed delta.
 */
function useRuntimeChanges(
  sessionId: string,
  controls: Controls,
  supportsConfigInheritance: boolean,
) {
  const latest = useLatestRef({ supportsConfigInheritance, ws: controls });
  const isFastModePending = useSessionCommandPending(sessionId, FAST_MODE_COMMAND_KINDS);
  return useMemo(
    () => ({
      isFastModePending,
      onFastModeChange: (enabled: boolean): void => {
        if (isFastModePending) return;
        changeFastMode(latest.current, enabled).catch((error: unknown) =>
          toastError(
            error,
            translateUi(
              "conversation.stream.useAgentSessionModelAndProfile.couldNotUpdateFastMode",
              "Could not update fast mode",
            ),
          ),
        );
      },
      onModelChange: (providerId: string, modelId: string): void =>
        handleModelChange(providerId, modelId, latest.current),
      onThinkingEffortChange: (effort: string | undefined): void =>
        applyThinkingEffort(latest.current, effort),
    }),
    [isFastModePending, latest],
  );
}

/**
 * A conversation's runtime choices on another machine, as its own composer
 * offers them locally: that machine's agents, models, modes, access, effort,
 * Fast mode and profiles (read from it), each change sent over the session's
 * socket there. Nothing is read from or written to this machine's settings.
 */
export function useRemoteSessionRuntime(
  nodeId: string,
  projectPath: string,
  sessionId: string,
  controls: Controls,
  reachable: boolean,
) {
  const selection = controls.currentSelection;
  const catalog = useAgentCatalog({ cwd: projectPath, machine: nodeId, enabled: reachable });
  const model = useAgentSessionModelState({
    agentCatalog: catalog.data,
    currentProviderId: selection?.providerId,
    currentModelId: selection?.modelId,
    runtimeProvider: selection?.providerId,
    onProviderChange: undefined,
    hasConversation: true,
  });
  const activeProvider = catalog.data?.providers.find(
    (provider) => provider.id === model.activeProviderId,
  );
  const supportsProfiles = Boolean(activeProvider?.profile_capability);
  const supportsConfigInheritance = Boolean(
    activeProvider?.profile_capability?.supports_config_inheritance,
  );
  const profile = useAgentProfileSelection({
    providerId: model.activeProviderId,
    supportsProfiles: supportsProfiles && reachable,
    cwd: projectPath,
    wsSessionId: sessionId,
    sessionProfile: controls.currentProfile,
    onSessionProfileChange: controls.setProfile,
    machine: nodeId,
  });
  const enabledOptInModes = useMachineOptInModes(nodeId, model.activeProviderId, reachable);
  const providerModes = useMemo(
    () =>
      restrictPermissionModesToSession(activeProvider?.modes ?? NO_MODES, controls.sessionConfig),
    [activeProvider?.modes, controls.sessionConfig],
  );
  const changes = useRuntimeChanges(sessionId, controls, supportsConfigInheritance);
  const handlePermissionModeToggle = usePermissionModeToggle(
    sessionId,
    model.activeProviderId,
    enabledOptInModes,
    providerModes,
  );
  const handlePermissionModeSet = usePermissionModeSet(sessionId);
  const sessionConfigControls = useRemoteSessionConfig(controls);
  // Unknown (catalog still loading) keeps the local default: Enter steers.
  const steeringAcknowledged =
    !controls.isCompacting &&
    (controls.supportsPromptReceipts ?? activeProvider?.steering_acknowledged ?? true);
  const providerAccessModes = activeProvider?.access_modes ?? NO_ACCESS_MODES;
  // Stable while nothing changed: the composer is memoized on it.
  return useMemo(
    () => ({
      model,
      supportsProfiles,
      profile,
      enabledOptInModes,
      providerModes,
      providerAccessModes,
      ...changes,
      handlePermissionModeToggle,
      handlePermissionModeSet,
      sessionConfigControls,
      steeringAcknowledged,
    }),
    [
      enabledOptInModes,
      handlePermissionModeSet,
      handlePermissionModeToggle,
      changes,
      model,
      profile,
      providerAccessModes,
      providerModes,
      sessionConfigControls,
      steeringAcknowledged,
      supportsProfiles,
    ],
  );
}

export type RemoteSessionRuntime = ReturnType<typeof useRemoteSessionRuntime>;
