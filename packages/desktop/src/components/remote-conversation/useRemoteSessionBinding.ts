import { useEffect } from "react";
import { useLatestRef } from "@/hooks/useLatestRef";
import { useWebSocketSessionControls } from "@/hooks/useWebSocketSession";
import { toastError } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import { providerAccessModeConfig } from "@/lib/provider-access-modes";
import { takeFirstPrompt, type PendingFirstPrompt } from "@/lib/mesh/pending-first-prompt";
import { useWsSessionStore } from "@/stores/ws-session-store";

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
  onFirstPromptFailed: (text: string) => void,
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
  useFirstPrompt(sessionId, serverSessionId, controls, onFirstPromptFailed);
  useRemoteSlashCommands(sessionId, serverSessionId, projectPath, controls);
  // The machine is back: reopen now rather than at the socket's next backoff step.
  useEffect(() => {
    if (reachable) useWsSessionStore.getState().connect(sessionId);
  }, [reachable, sessionId]);
  return controls;
}

/**
 * The first prompt of a conversation this device started on the machine:
 * the provider, model and modes picked in the composer first, then the
 * prompt with its branch setup. A failure gives the text back to the composer.
 */
function useFirstPrompt(
  sessionId: string,
  serverSessionId: string,
  controls: Controls,
  onFailed: (text: string) => void,
): void {
  const { deliverPrompt } = controls;
  const latestControls = useLatestRef(controls);
  useEffect(() => {
    if (serverSessionId === "") return;
    const prompt = takeFirstPrompt(sessionId);
    if (!prompt) return;
    applyComposerPicks(sessionId, prompt, latestControls.current);
    deliverPrompt(prompt.text, prompt.options).catch((error: unknown) => {
      toastError(
        error,
        translateUi("conversation.webSocketSessionAgentTab.messageNotSent", "Message not sent"),
      );
      onFailed(prompt.text);
    });
  }, [deliverPrompt, latestControls, onFailed, serverSessionId, sessionId]);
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
