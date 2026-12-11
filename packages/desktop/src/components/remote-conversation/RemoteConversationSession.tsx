import { memo, useMemo, useRef, type ReactElement } from "react";
import type { AgentPromptBarHandle } from "@/components/AgentPromptBar";
import { AgentSessionStreamNotice } from "@/components/agent-session/AgentSessionStreamNotice";
import { turnClockFromStatus } from "@/lib/turn-clock";
import { selectRemoteSessionStatus, useRemoteStatusStore } from "@/stores/remote-status-store";
import { remoteSessionId } from "@/stores/ws-session-targets";
import { RemoteComposer, useRestoreDraft } from "./RemoteComposer";
import { RemoteTranscript } from "./RemoteTranscript";
import { useRemoteSessionBinding } from "./useRemoteSessionBinding";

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
 * Another machine's conversation: its live transcript and status, and the
 * composer that drives it there (prompts, gates, Stop).
 */
export const RemoteConversationSession = memo(function RemoteConversationSession({
  nodeId,
  machineName,
  featureId,
  projectPath,
  reachable,
}: RemoteConversationSessionProps): ReactElement {
  const sessionId = remoteSessionId(nodeId, featureId);
  const promptBarRef = useRef<AgentPromptBarHandle>(null);
  const restoreDraft = useRestoreDraft(promptBarRef);
  const controls = useRemoteSessionBinding(
    sessionId,
    featureId,
    projectPath,
    reachable,
    restoreDraft,
  );
  const statusEntry = useRemoteStatusStore((state) =>
    selectRemoteSessionStatus(state, nodeId, controls.sessionDbId),
  );
  const status = reachable ? (statusEntry?.status ?? "idle") : "idle";
  const turnClock = useMemo(() => turnClockFromStatus(statusEntry), [statusEntry]);
  return (
    <>
      <RemoteTranscript sessionId={sessionId} status={status} turnClock={turnClock} />
      <AgentSessionStreamNotice sessionId={sessionId} />
      <RemoteComposer
        sessionId={sessionId}
        controls={controls}
        machineName={machineName}
        status={status}
        reachable={reachable}
        promptBarRef={promptBarRef}
      />
    </>
  );
});
