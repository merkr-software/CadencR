import { memo, useEffect, useMemo, useRef, type ReactElement, type RefObject } from "react";
import type { AgentPromptBarHandle } from "@/components/AgentPromptBar";
import { isMobileViewport } from "@/hooks/useIsMobile";
import { McpServerScope } from "@/lib/mcp-server-scope";
import { MachineScope } from "@/lib/mesh/machine-scope";
import { turnClockFromStatus } from "@/lib/turn-clock";
import { selectRemoteSessionStatus, useRemoteStatusStore } from "@/stores/remote-status-store";
import { remoteSessionId } from "@/stores/ws-session-targets";
import { RemoteComposer, useRestorePrompt } from "./RemoteComposer";
import { RemoteTranscript } from "./RemoteTranscript";
import { useRemoteSessionBinding } from "./useRemoteSessionBinding";
import { useRemoteSessionRuntime } from "./useRemoteSessionRuntime";

interface RemoteConversationSessionProps {
  nodeId: string;
  machineName: string;
  /** The conversation's id on its machine. */
  featureId: number;
  /** Its project's id there. */
  projectId: number;
  /** Its uuid, the same on every machine. */
  uuid: string;
  /** Its project's folder on its machine. */
  projectPath: string;
  /** The machine answers (online or reconnecting). */
  reachable: boolean;
}

/**
 * A notification click opened this conversation: put the caret in its
 * composer, as a local conversation does. Not on a phone, where focus would
 * pop the keyboard.
 */
function useFocusFromNotification(promptBarRef: RefObject<AgentPromptBarHandle | null>): void {
  useEffect(() => {
    const handler = (): void => {
      if (!isMobileViewport()) promptBarRef.current?.focusInput();
    };
    window.addEventListener("cadencr:focus-prompt", handler);
    return () => window.removeEventListener("cadencr:focus-prompt", handler);
  }, [promptBarRef]);
}

/**
 * Another machine's conversation: its live transcript and status, and the
 * composer that drives it there (prompts, queue, model and mode, gates,
 * Stop). Ids inside it are that machine's (`MachineScope`).
 */
export const RemoteConversationSession = memo(function RemoteConversationSession({
  nodeId,
  machineName,
  featureId,
  projectId,
  uuid,
  projectPath,
  reachable,
}: RemoteConversationSessionProps): ReactElement {
  const sessionId = remoteSessionId(nodeId, featureId);
  const promptBarRef = useRef<AgentPromptBarHandle>(null);
  const restorePrompt = useRestorePrompt(promptBarRef);
  const controls = useRemoteSessionBinding(
    sessionId,
    featureId,
    projectPath,
    reachable,
    restorePrompt,
  );
  const runtime = useRemoteSessionRuntime(nodeId, projectPath, sessionId, controls, reachable);
  const statusEntry = useRemoteStatusStore((state) =>
    selectRemoteSessionStatus(state, nodeId, controls.sessionDbId),
  );
  const status = reachable ? (statusEntry?.status ?? "idle") : "idle";
  const turnClock = useMemo(() => turnClockFromStatus(statusEntry), [statusEntry]);
  const conversation = useMemo(() => ({ nodeId, uuid }), [nodeId, uuid]);
  useFocusFromNotification(promptBarRef);
  return (
    <MachineScope nodeId={nodeId} featureId={featureId}>
      <McpServerScope
        providerId={controls.currentSelection?.providerId}
        projectId={projectId}
        reachable={reachable}
      >
        <RemoteTranscript sessionId={sessionId} status={status} turnClock={turnClock} />
        <RemoteComposer
          sessionId={sessionId}
          conversation={conversation}
          controls={controls}
          runtime={runtime}
          machineName={machineName}
          status={status}
          reachable={reachable}
          promptBarRef={promptBarRef}
        />
      </McpServerScope>
    </MachineScope>
  );
});
