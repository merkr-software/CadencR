import { memo, useMemo, type ReactElement, type RefObject } from "react";
import { MetaBar, type MetaBarHandle } from "@/components/agent-session/MetaBar";
import type { SessionInfoPanelProps } from "@/components/agent-session/SessionInfoChip";
import type { useWebSocketSessionControls } from "@/hooks/useWebSocketSession";
import { modeIncompatibleReason } from "@/components/agent-session/mode-incompatible-reason";
import { useUiTranslation } from "@/lib/i18n/ui";
import { parseThinkingEffort } from "@/shared/thinking-effort";
import type { RemoteSessionRuntime } from "./useRemoteSessionRuntime";

type Controls = ReturnType<typeof useWebSocketSessionControls>;

const NO_AUTO_SCROLL = (): void => undefined;

interface RemoteSessionInstrumentsProps {
  controls: Controls;
  runtime: RemoteSessionRuntime;
  metaBarRef: RefObject<MetaBarHandle | null>;
  onModelSelected: () => void;
}

/**
 * The composer's instruments for a conversation on another machine: its mode,
 * model, effort, Fast mode, access and session options, as that machine
 * offers them. Every change goes to the session there, never to this
 * machine's defaults.
 */
export const RemoteSessionInstruments = memo(function RemoteSessionInstruments({
  controls,
  runtime,
  metaBarRef,
  onModelSelected,
}: RemoteSessionInstrumentsProps): ReactElement {
  const { t } = useUiTranslation();
  const hasAccessModes = runtime.providerAccessModes.length > 0;
  return (
    <MetaBar
      ref={metaBarRef}
      section="instruments"
      variant="session"
      showAutoScrollChip={false}
      autoScrollEnabled={false}
      onToggleAutoScroll={NO_AUTO_SCROLL}
      showWorktreeChip={false}
      permissionMode={controls.permissionMode}
      onPermissionModeToggle={runtime.handlePermissionModeToggle}
      onPermissionModeSet={runtime.handlePermissionModeSet}
      modeIncompatibleReason={modeIncompatibleReason(
        {
          providerId: controls.currentSelection?.providerId,
          permissionMode: controls.permissionMode,
          providerModes: runtime.providerModes,
          modelSupportsAutoMode: runtime.model.visibleModels.find(
            (item) => item.id === controls.currentSelection?.modelId,
          )?.supports_auto_mode,
        },
        t,
      )}
      enabledOptInModes={runtime.enabledOptInModes}
      providerModes={runtime.providerModes}
      providerAccessModes={runtime.providerAccessModes}
      accessMode={hasAccessModes ? controls.accessMode : undefined}
      accessModeDefault={hasAccessModes ? controls.accessMode : undefined}
      isAccessModePending={false}
      onAccessModeChange={hasAccessModes ? controls.setAccessMode : undefined}
      onModelChange={runtime.onModelChange}
      currentThinkingEffort={parseThinkingEffort(controls.currentThinkingEffort)}
      supportedThinkingEfforts={runtime.model.supportedThinkingEfforts}
      onThinkingEffortChange={runtime.onThinkingEffortChange}
      supportsFastMode={runtime.model.supportsFastMode}
      fastMode={controls.fastMode}
      isFastModePending={runtime.isFastModePending}
      onFastModeChange={runtime.onFastModeChange}
      currentSelection={controls.currentSelection}
      models={runtime.model.visibleModels}
      canChangeProvider={false}
      isRunning={false}
      onModelSelected={onModelSelected}
      sessionConfigControls={runtime.sessionConfigControls}
    />
  );
});

/**
 * The composer's "…" menu for a conversation on another machine: its agent
 * and that machine's profiles. Its session id, resume command and "Sync from
 * CLI" are left out: they act on a CLI and files that are there, not here.
 */
export function useRemoteSessionInfo(
  controls: Controls,
  runtime: RemoteSessionRuntime,
): SessionInfoPanelProps | undefined {
  const providerId = controls.currentSelection?.providerId;
  const { profile, supportsProfiles } = runtime;
  return useMemo(
    () =>
      providerId
        ? {
            runtimeProvider: providerId,
            projectPath: undefined,
            isRunning: false,
            claudeProfile: profile.selectedClaudeProfile,
            claudeProfiles: profile.claudeProfiles,
            claudeProfilesLoading: profile.claudeProfilesLoading,
            claudeProfilesError: profile.claudeProfilesError,
            activeClaudeProfile: profile.activeClaudeProfile,
            onClaudeProfileChange: profile.handleClaudeProfileChange,
            showProfileSelector: supportsProfiles,
          }
        : undefined,
    [profile, providerId, supportsProfiles],
  );
}
