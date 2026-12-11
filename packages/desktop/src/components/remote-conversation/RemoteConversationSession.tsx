import { memo, useEffect, useMemo, type ReactElement } from "react";
import { AgentSessionStreamNotice } from "@/components/agent-session/AgentSessionStreamNotice";
import { useWebSocketSessionControls } from "@/hooks/useWebSocketSession";
import { turnClockFromStatus } from "@/lib/turn-clock";
import { selectRemoteSessionStatus, useRemoteStatusStore } from "@/stores/remote-status-store";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { remoteSessionId } from "@/stores/ws-session-targets";
import { RemoteConversationFooter, type RemoteGate } from "./RemoteConversationFooter";
import { RemoteTranscript } from "./RemoteTranscript";

interface RemoteConversationSessionProps {
  nodeId: string;
  machineName: string;
  /** The conversation's id on its machine. */
  featureId: number;
  /** Its project's folder on its machine. */
  projectPath: string;
  /** The machine answers (online or reconnecting). */
  reachable: boolean;
}

/**
 * Binds this viewer to the session on its machine once the socket is open
 * and the saved history read, as a phone opening it would: the machine
 * streams the live turn to it from then on. It sends nothing else.
 */
function useRemoteSessionBinding(
  sessionId: string,
  featureId: number,
  projectPath: string,
  reachable: boolean,
): ReturnType<typeof useWebSocketSessionControls> {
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
  // The machine is back: reopen now rather than at the socket's next backoff step.
  useEffect(() => {
    if (reachable) useWsSessionStore.getState().connect(sessionId);
  }, [reachable, sessionId]);
  return controls;
}

/** Another machine's conversation: its live transcript, its status, and what it waits on. */
export const RemoteConversationSession = memo(function RemoteConversationSession({
  nodeId,
  machineName,
  featureId,
  projectPath,
  reachable,
}: RemoteConversationSessionProps): ReactElement {
  const sessionId = remoteSessionId(nodeId, featureId);
  const controls = useRemoteSessionBinding(sessionId, featureId, projectPath, reachable);
  const statusEntry = useRemoteStatusStore((state) =>
    selectRemoteSessionStatus(state, nodeId, controls.sessionDbId),
  );
  const status = reachable ? (statusEntry?.status ?? "idle") : "idle";
  const turnClock = useMemo(() => turnClockFromStatus(statusEntry), [statusEntry]);
  const { pendingQuestions, pendingPermission, pendingPlanApproval } = controls;
  const gate = useMemo<RemoteGate>(
    () => ({
      questions: pendingQuestions,
      permission: pendingPermission,
      planApproval: pendingPlanApproval,
    }),
    [pendingPermission, pendingPlanApproval, pendingQuestions],
  );
  return (
    <>
      <RemoteTranscript sessionId={sessionId} status={status} turnClock={turnClock} />
      <AgentSessionStreamNotice sessionId={sessionId} />
      <RemoteConversationFooter
        machineName={machineName}
        waiting={status === "question"}
        offline={!reachable}
        gate={gate}
      />
    </>
  );
});
