import { translateUi } from "@/lib/i18n/ui";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  useAgentCatalog,
  type RuntimeProviderAccessModeOption,
  type RuntimeProviderModeOption,
} from "@/api/agentRuntime";
import {
  getGetProjectSettingsQueryKey,
  useGetProjectSettings,
  useSetProjectSetting,
} from "@/api/generated";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiErrorMessage } from "@/lib/api-errors";
import { providerAccessModeConfig } from "@/lib/provider-access-modes";
import { useSessionModes } from "@/hooks/useSessionModes";
import { useResolvedModelContext } from "@/contexts/ResolvedModelContext";
import { useWebSocketSessionControls } from "@/hooks/useWebSocketSession";
import { useSessionConfigLoader } from "@/hooks/useSessionConfigLoader";
import { useEnabledOptInModes } from "@/hooks/useEnabledOptInModes";
import { useProjectSidebarWorkspace } from "@/hooks/useSidebarWorkspaces";
import {
  DEFAULT_WORKTREE_MODE_KEY,
  defaultWorktreeModeFromSettings,
  defaultWorktreeModeMutationKey,
} from "@/lib/default-worktree-mode";
import {
  defaultWorktreeMode,
  worktreeModeToProjectDefault,
  type WorktreeMode,
} from "@/lib/worktree-mode";
import { supportedThinkingEffortLevels } from "@/shared/thinking-effort";
import type { PermissionMode } from "@/types/permission-mode";
import type { AccessMode } from "@/types/access-mode";
import { useAccessModeSetting } from "@/hooks/useAccessModeSetting";
import {
  usePermissionModeSet,
  usePermissionModeToggle,
} from "@/components/WebSocketSessionPermissionMode";
import type { ClaudeProfileSelection } from "@/components/agent-session/useClaudeProfileSelection";
import { useAgentProfileSelection } from "@/components/agent-session/useAgentProfileSelection";
import { trackFeature } from "@/lib/feature-usage";

type WsSession = ReturnType<typeof useWebSocketSessionControls>;
interface WorktreePreferenceControls {
  worktreeMode: WorktreeMode;
  setWorktreeMode: (mode: WorktreeMode) => void;
}

interface RuntimeSelectionControls {
  agentCatalog: ReturnType<typeof useAgentCatalog>;
  resolvedProviderId: string;
  resolvedModelId: string;
  activeProviderId: string;
  supportedThinkingEfforts: ReturnType<typeof supportedThinkingEffortLevels>;
  enabledOptInModes: PermissionMode[];
  providerModes: readonly RuntimeProviderModeOption[] | undefined;
  providerAccessModes: readonly RuntimeProviderAccessModeOption[];
  /** Whether the session's model can hold an `auto`-risk mode (unknown: undefined). */
  modelSupportsAutoMode: boolean | undefined;
  /** Mid-turn prompts reach the running turn and are acknowledged. */
  steeringAcknowledged: boolean;
  /** `/compact` is a session action Cadencr performs (catalog `compact_action`). */
  compactAction: boolean;
}

interface AccessControls {
  ws: WsSession;
  accessMode: AccessMode;
  accessModeDefault: AccessMode;
  isAccessModePending: boolean;
  handleAccessModeChange: (mode: AccessMode) => void;
}

export interface SessionControls
  extends WorktreePreferenceControls, RuntimeSelectionControls, AccessControls {
  selectedBranch: string | null;
  setSelectedBranch: Dispatch<SetStateAction<string | null>>;
  initializedRef: RefObject<string | null>;
  handlePermissionModeToggle: () => void;
  handlePermissionModeSet: (mode: PermissionMode) => void;
  claudeProfile: ClaudeProfileSelection;
  supportsProfiles: boolean;
  supportsConfigInheritance: boolean;
  initialCwd: string;
}

function useWorktreePreference(projectId: number): WorktreePreferenceControls {
  // Isolation is the default: until the project's saved preference loads (or
  // when it has none), a new conversation works in its own worktree.
  const [worktreeMode, setWorktreeModeState] = useState<WorktreeMode>("from_branch_worktree");
  const seededProjectRef = useRef<number | null>(null);
  const { data: projectSettingsData } = useGetProjectSettings(projectId);
  const queryClient = useQueryClient();
  const setProjectSetting = useSetProjectSetting({
    mutation: { mutationKey: defaultWorktreeModeMutationKey(projectId) },
  });
  const projectDefault = defaultWorktreeModeFromSettings(projectSettingsData, "new");
  // Seed the picker from the project's saved default once settings load — once
  // per project so a later settle doesn't clobber an explicit choice.
  useEffect(() => {
    if (projectSettingsData == null || seededProjectRef.current === projectId) {
      return;
    }
    seededProjectRef.current = projectId;
    setWorktreeModeState(defaultWorktreeMode(projectDefault));
  }, [projectDefault, projectId, projectSettingsData]);
  const setWorktreeMode = useCallback(
    (next: WorktreeMode): void => {
      // Only the two modes that map to the project default are a setting;
      // branch-specific ones (reuse / from_branch) are this conversation's own
      // pick, as is a mode whose default the backend already holds.
      const nextDefault = worktreeModeToProjectDefault(next);
      if (nextDefault == null || nextDefault === projectDefault) {
        setWorktreeModeState(next);
        return;
      }
      // The picker shows its saving state meanwhile (`useMutationPending` on the key).
      if (setProjectSetting.isPending) return;
      setProjectSetting.mutate(
        { id: projectId, data: { key: DEFAULT_WORKTREE_MODE_KEY, value: nextDefault } },
        {
          onSuccess: () => {
            setWorktreeModeState(next);
            void queryClient.invalidateQueries({
              queryKey: getGetProjectSettingsQueryKey(projectId),
            });
          },
          onError: (err) =>
            toast.error(
              translateUi(
                "conversation.webSocketSessionControls.couldNotSaveWorktreeDefault",
                "Could not save the project's worktree default: {{message}}",
                {
                  message: apiErrorMessage(
                    err,
                    translateUi(
                      "conversation.webSocketSessionControls.unknownError",
                      "Unknown error",
                    ),
                  ),
                },
              ),
            ),
        },
      );
    },
    [projectDefault, projectId, queryClient, setProjectSetting],
  );
  return useMemo(() => ({ worktreeMode, setWorktreeMode }), [setWorktreeMode, worktreeMode]);
}

function useRuntimeSelection(
  ws: WsSession,
  effectiveCwd: string,
  agentCatalogEnabled: boolean,
  catalogClaudeProfile: string | undefined,
  resolvedProviderId: string,
): RuntimeSelectionControls {
  const { resolveModel } = useResolvedModelContext();
  const activeProviderId = ws.currentSelection?.providerId ?? resolvedProviderId;
  const agentCatalog = useAgentCatalog({
    cwd: effectiveCwd,
    provider: catalogClaudeProfile ? activeProviderId : undefined,
    profile: catalogClaudeProfile,
    enabled: agentCatalogEnabled,
  });
  const resolvedModelId = resolveModel("session");
  // `currentSelection` is the backend-confirmed pair; before it arrives, fall
  // back to the client-resolved provider so pre-connection UI (Claude profile
  // selector, catalog probe) isn't blocked on a round trip.
  const activeProvider = agentCatalog.data?.providers.find(
    (provider) => provider.id === activeProviderId,
  );
  const activeSessionModel = ws.currentSelection
    ? agentCatalog.data?.providers
        .find((provider) => provider.id === ws.currentSelection?.providerId)
        ?.models.find((model) => model.id === ws.currentSelection?.modelId)
    : undefined;
  const supportedThinkingEfforts = supportedThinkingEffortLevels(activeSessionModel);
  const enabledOptInModes = useEnabledOptInModes(activeProviderId);
  const { providerModes, providerAccessModes } = useSessionModes(
    ws,
    activeProviderId,
    activeProvider,
  );
  const modelSupportsAutoMode = activeSessionModel?.supports_auto_mode ?? undefined;
  // Unknown (catalog still loading) keeps today's behavior: Enter steers.
  const steeringAcknowledged =
    !ws.isCompacting &&
    (ws.supportsPromptReceipts ?? activeProvider?.steering_acknowledged ?? true);
  const compactAction = activeProvider?.compact_action ?? false;
  return useMemo(
    () => ({
      modelSupportsAutoMode,
      steeringAcknowledged,
      compactAction,
      agentCatalog,
      resolvedProviderId,
      resolvedModelId,
      activeProviderId,
      supportedThinkingEfforts,
      enabledOptInModes,
      providerModes,
      providerAccessModes,
    }),
    [
      activeProviderId,
      agentCatalog,
      compactAction,
      enabledOptInModes,
      modelSupportsAutoMode,
      steeringAcknowledged,
      providerModes,
      providerAccessModes,
      resolvedModelId,
      resolvedProviderId,
      supportedThinkingEfforts,
    ],
  );
}

function useAccessControls(ws: WsSession, runtime: RuntimeSelectionControls): AccessControls {
  const { activeProviderId, providerAccessModes } = runtime;
  const provider = runtime.agentCatalog.data?.providers.find(({ id }) => id === activeProviderId);
  const config = providerAccessModeConfig(activeProviderId, {
    label: provider?.label ?? activeProviderId,
    accessModes: providerAccessModes,
  });
  const {
    globalAccessMode,
    isPending,
    isLoading,
    isError,
    providerLabel,
    handleAccessModeChange: handleGlobalAccessModeChange,
  } = useAccessModeSetting(config);
  const hasStartedConversation = ws.hasBlocks || ws.runtimeSessionId !== "";
  const followsDefault = !!providerLabel && !hasStartedConversation;
  const supported =
    !providerAccessModes.length || providerAccessModes.some(({ id }) => id === globalAccessMode);
  const defaultReady = followsDefault && supported && !isError && !isLoading && !isPending;
  const { accessMode: sessionAccessMode, setAccessMode } = ws;
  const accessMode = defaultReady ? globalAccessMode : sessionAccessMode;
  const isAccessModePending = isPending || (followsDefault && isLoading);
  const promptWs = useFirstPromptAccessMode(ws, defaultReady ? accessMode : null);
  const handleAccessModeChange = useCallback(
    (mode: AccessMode): void => {
      trackFeature("access_mode_change");
      if (mode !== sessionAccessMode) setAccessMode(mode);
      if (mode !== globalAccessMode) handleGlobalAccessModeChange(mode);
    },
    [globalAccessMode, handleGlobalAccessModeChange, sessionAccessMode, setAccessMode],
  );
  return useMemo(
    () => ({
      ws: promptWs,
      accessMode,
      accessModeDefault: globalAccessMode,
      isAccessModePending,
      handleAccessModeChange,
    }),
    [accessMode, globalAccessMode, handleAccessModeChange, isAccessModePending, promptWs],
  );
}

function useFirstPromptAccessMode(ws: WsSession, accessMode: AccessMode | null): WsSession {
  const { sendPrompt: dispatchPrompt, setAccessMode } = ws;
  const sendPrompt = useCallback<WsSession["sendPrompt"]>(
    (...args) => {
      // Empty sessions may have initialized before the workspace default changed.
      // Record the displayed choice even when it matches the pre-init seed.
      if (accessMode !== null) setAccessMode(accessMode);
      dispatchPrompt(...args);
    },
    [accessMode, dispatchPrompt, setAccessMode],
  );
  return useMemo(
    () => (accessMode === null ? ws : { ...ws, sendPrompt }),
    [accessMode, sendPrompt, ws],
  );
}

export function useSessionControls(
  sessionId: string,
  featureId: number,
  projectId: number,
  effectiveCwd: string,
  options?: { agentCatalogEnabled?: boolean },
): SessionControls {
  const ws = useWebSocketSessionControls(sessionId, featureId);
  const [selectedBranch, setSelectedBranch] = useState<string | null>(null);
  const initializedRef = useRef<string | null>(null);
  const worktree = useWorktreePreference(projectId);
  // Resolve the active provider and the Claude profile before the catalog query
  // so a profile chosen in the prompt-area selector scopes the model probe
  // (issue #76: the prompt selector must refresh the model list, like settings).
  // resolvedProviderId is computed once here and threaded into the runtime hook.
  const { resolveProvider } = useResolvedModelContext();
  const resolvedProviderId = resolveProvider("session");
  const activeProviderId = ws.currentSelection?.providerId ?? resolvedProviderId;
  const baseCatalog = useAgentCatalog({ cwd: effectiveCwd, enabled: options?.agentCatalogEnabled });
  const supportsProfiles = Boolean(
    baseCatalog.data?.providers.find((provider) => provider.id === activeProviderId)
      ?.profile_capability,
  );
  const supportsConfigInheritance = Boolean(
    baseCatalog.data?.providers.find((provider) => provider.id === activeProviderId)
      ?.profile_capability?.supports_config_inheritance,
  );
  const { defaultProfile } = useProjectSidebarWorkspace(projectId);
  const workspaceProfile =
    !ws.hasBlocks && !ws.runtimeSessionId && defaultProfile?.providerId === activeProviderId
      ? defaultProfile.profileId
      : undefined;
  const claudeProfile = useAgentProfileSelection({
    providerId: activeProviderId,
    supportsProfiles,
    cwd: effectiveCwd,
    wsSessionId: sessionId,
    sessionProfile: ws.currentProfile,
    workspaceProfile,
    onSessionProfileChange: ws.setProfile,
  });
  const runtime = useRuntimeSelection(
    ws,
    effectiveCwd,
    options?.agentCatalogEnabled ?? true,
    supportsProfiles ? claudeProfile.catalogProfile : undefined,
    resolvedProviderId,
  );
  useSessionConfigLoader(ws);
  const access = useAccessControls(ws, runtime);
  const handlePermissionModeToggle = usePermissionModeToggle(
    sessionId,
    runtime.activeProviderId,
    runtime.enabledOptInModes,
    runtime.providerModes,
  );
  const handlePermissionModeSet = usePermissionModeSet(sessionId);
  return useMemo<SessionControls>(
    () => ({
      ...worktree,
      selectedBranch,
      setSelectedBranch,
      initializedRef,
      ...runtime,
      handlePermissionModeToggle,
      handlePermissionModeSet,
      claudeProfile,
      supportsProfiles,
      supportsConfigInheritance,
      ...access,
      initialCwd: effectiveCwd,
    }),
    [
      claudeProfile,
      access,
      effectiveCwd,
      handlePermissionModeSet,
      handlePermissionModeToggle,
      initializedRef,
      runtime,
      selectedBranch,
      supportsProfiles,
      supportsConfigInheritance,
      worktree,
    ],
  );
}
