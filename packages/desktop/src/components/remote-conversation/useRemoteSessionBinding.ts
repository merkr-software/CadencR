import { useEffect } from "react";
import { useLatestRef } from "@/hooks/useLatestRef";
import { useWebSocketSessionControls } from "@/hooks/useWebSocketSession";
import { toastError } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import { providerAccessModeConfig } from "@/lib/provider-access-modes";
import { changeFastMode } from "@/components/WebSocketSessionAgentTab";
import { getMachineClient } from "@/lib/mesh/machine-registry";
import {
  releaseFirstPrompt,
  settleFirstPrompt,
  takeFirstPrompt,
  type PendingFirstPrompt,
} from "@/lib/mesh/pending-first-prompt";
import { machineDisplayName, useMachineRegistryStore } from "@/stores/machine-registry-store";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { remoteSessionNode } from "@/stores/ws-session-targets";
import { resolveFirstPromptExtras, type FirstPromptExtras } from "./first-prompt-extras";

type Controls = ReturnType<typeof useWebSocketSessionControls>;

/**
 * Binds this viewer to the session on its machine once the socket is open
 * and the saved history read, as a phone opening it would: the machine
 * streams the live turn to it from then on. A conversation this device just
 * started there gets its first prompt once bound (`pending-first-prompt`).
 */
export function useRemoteSessionBinding(
  sessionId: string,
  featureId: number,
  projectPath: string,
  reachable: boolean,
  /** Gives the text back to the composer; false when none is on screen. */
  onFirstPromptFailed: (text: string) => boolean,
): Controls {
  const controls = useWebSocketSessionControls(sessionId, featureId);
  const { isConnected, initSession } = controls;
  const serverSessionId = useWsSessionStore(
    (state) => state.sessions[sessionId]?.serverSessionId ?? "",
  );
  const persistedLoaded = useWsSessionStore(
    (state) => state.sessions[sessionId]?.persistedLoaded ?? false,
  );
  useEffect(() => {
    if (!isConnected || serverSessionId !== "" || !persistedLoaded) return;
    if (useWsSessionStore.getState().sessions[sessionId]?.initRequestId) return;
    initSession({ cwd: projectPath, featureId });
  }, [
    featureId,
    initSession,
    isConnected,
    persistedLoaded,
    projectPath,
    serverSessionId,
    sessionId,
  ]);
  useFirstPrompt(sessionId, serverSessionId, projectPath, controls, onFirstPromptFailed);
  useRemoteSlashCommands(sessionId, serverSessionId, projectPath, controls);
  // The machine is back: reopen now rather than at the socket's next backoff step.
  useEffect(() => {
    if (reachable) useWsSessionStore.getState().connect(sessionId);
  }, [reachable, sessionId]);
  return controls;
}

/** The profile and Fast mode picked here, checked against the conversation's machine. */
async function firstPromptExtras(
  sessionId: string,
  projectPath: string,
  prompt: PendingFirstPrompt,
  controls: Controls,
): Promise<FirstPromptExtras> {
  const nodeId = remoteSessionNode(sessionId);
  if (!nodeId || !getMachineClient(nodeId)) return { claudeProfile: undefined, fastMode: null };
  return resolveFirstPromptExtras(prompt, {
    machine: nodeId,
    machineName: machineDisplayName(useMachineRegistryStore.getState(), nodeId),
    projectPath,
    currentProviderId: controls.currentSelection?.providerId,
    currentModelId: controls.currentSelection?.modelId,
  });
}

/** The picks, Fast mode, then the prompt with its profile and branch setup. */
async function sendFirstPrompt(
  sessionId: string,
  projectPath: string,
  prompt: PendingFirstPrompt,
  latest: { readonly current: Controls },
): Promise<void> {
  const extras = await firstPromptExtras(sessionId, projectPath, prompt, latest.current);
  const controls = latest.current;
  applyComposerPicks(sessionId, prompt, controls);
  if (extras.fastMode) {
    await changeFastMode({ ...extras.fastMode, ws: controls }, true);
  }
  await controls.deliverPrompt(prompt.text, {
    ...prompt.options,
    claudeProfile: extras.claudeProfile,
  });
}

/**
 * The first prompt of a conversation this device started on the machine:
 * the provider, model, modes and Fast mode picked in the composer first, then
 * the prompt with its profile and branch setup. A failure gives the text back
 * to the composer.
 */
function useFirstPrompt(
  sessionId: string,
  serverSessionId: string,
  projectPath: string,
  controls: Controls,
  onFailed: (text: string) => boolean,
): void {
  const latestControls = useLatestRef(controls);
  useEffect(() => {
    if (serverSessionId === "") return;
    const prompt = takeFirstPrompt(sessionId);
    if (!prompt) return;
    sendFirstPrompt(sessionId, projectPath, prompt, latestControls).then(
      () => settleFirstPrompt(sessionId),
      (error: unknown) => {
        toastError(
          error,
          translateUi("conversation.webSocketSessionAgentTab.messageNotSent", "Message not sent"),
        );
        // Back in the composer, or kept to try again when the conversation reopens.
        if (onFailed(prompt.text)) settleFirstPrompt(sessionId);
        else releaseFirstPrompt(sessionId, prompt);
      },
    );
  }, [latestControls, onFailed, projectPath, serverSessionId, sessionId]);
}

/**
 * What the composer picked and the machine's new session does not have yet,
 * sent before the prompt, in order. A provider or model switch resets the
 * modes and effort there, so after one they are all sent again.
 */
function applyComposerPicks(sessionId: string, prompt: PendingFirstPrompt, controls: Controls) {
  const session = useWsSessionStore.getState().sessions[sessionId];
  const { selection, settings } = prompt;
  const current = session?.currentSelection;
  let switched = false;
  if (selection && current?.providerId === selection.providerId) {
    // Same provider: a model change.
    if (current.modelId !== selection.modelId) {
      controls.setModel(selection.modelId, selection.providerId);
      switched = true;
    }
  } else if (selection) {
    // Another provider: the atomic provider switch.
    controls.setProvider(selection.providerId, selection.modelId);
    switched = true;
  }
  if (switched || session?.permissionMode !== settings.permissionMode)
    controls.setPermissionMode(settings.permissionMode);
  // Only a provider with an access axis takes one (the composer shows its chip then).
  const hasAccessAxis = providerAccessModeConfig(selection?.providerId ?? current?.providerId);
  if (hasAccessAxis && (switched || session?.accessMode !== settings.accessMode))
    controls.setAccessMode(settings.accessMode);
  const effort = settings.thinkingEffort;
  if (effort !== undefined && (switched || session?.currentThinkingEffort !== effort))
    controls.setThinkingEffort(effort);
}

/** The provider's `/` and `$` commands, listed by the machine over the session's socket. */
function useRemoteSlashCommands(
  sessionId: string,
  serverSessionId: string,
  projectPath: string,
  controls: Controls,
): void {
  const providerId = controls.currentSelection?.providerId;
  useEffect(() => {
    if (serverSessionId === "" || !providerId) return;
    useWsSessionStore.getState().requestSlashCommands(sessionId, projectPath, providerId);
  }, [projectPath, providerId, serverSessionId, sessionId]);
}
