import { useEffect } from "react";
import { useWebSocketSessionControls } from "@/hooks/useWebSocketSession";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { useRemoteFirstPrompt, type RestoreFirstPrompt } from "./useRemoteFirstPrompt";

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
  /** Gives the first prompt back to this conversation's composer; false when none is on screen. */
  onFirstPromptFailed: RestoreFirstPrompt,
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
  useRemoteFirstPrompt(sessionId, serverSessionId, projectPath, onFirstPromptFailed);
  useRemoteSlashCommands(sessionId, serverSessionId, projectPath, controls);
  // The machine is back: reopen now rather than at the socket's next backoff step.
  useEffect(() => {
    if (reachable) useWsSessionStore.getState().connect(sessionId);
  }, [reachable, sessionId]);
  return controls;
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
