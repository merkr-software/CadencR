import { memo, useCallback, type ReactElement } from "react";
import {
  AgentSessionHistoryFailure,
  useIsHistoryLoading,
} from "@/components/agent-session/AgentSessionHistoryFailure";
import { StreamSessionProvider } from "@/components/agent-session/agent-session-context";
import { AgentSessionStreamContent } from "@/components/agent-session/AgentSessionStreamContent";
import { STATUS_BADGE } from "@/components/agent-session/constants";
import { STREAM_DISSOLVE_PROPS } from "@/components/agent-session/stream-fade";
import { TranscriptLoading } from "@/components/agent-session/TranscriptLoading";
import { useAgentSessionScroll } from "@/components/agent-session/useAgentSessionScroll";
import { useStableTurnClock } from "@/components/TurnWorkingLabel";
import { useSetting } from "@/hooks/useSetting";
import { useWorkspaceSessionSelector } from "@/hooks/useWorkspaceSession";
import { selectTranscriptState } from "@/hooks/ws-session-snapshot";
import {
  AGENT_SUMMARY_MODE_SETTING_KEY,
  AGENT_VERBOSITY_SETTING_KEY,
  parseAgentSummaryMode,
  parseAgentVerbosityMode,
} from "@/lib/agent-verbosity";
import type { TurnClock } from "@/lib/turn-clock";
import type { HistoryGapFillDirection } from "@/stores/ws-history-gaps";
import { useWsSessionStore } from "@/stores/ws-session-store";
import type { LiveAgentStatus } from "@/types/agent";

interface RemoteTranscriptProps {
  sessionId: string;
  status: LiveAgentStatus;
  turnClock: TurnClock | null;
}

/**
 * Another machine's transcript, streamed from its socket. Rendered outside a
 * session scope on purpose: transcript affordances that act on the session
 * (rewind, fork, resume, error recovery, widget answers) read no session and
 * stay inert, and no workspace provides editor, terminal or browser actions.
 * Answering and sending from here arrive with delegation (p2b).
 */
export const RemoteTranscript = memo(function RemoteTranscript({
  sessionId,
  status,
  turnClock,
}: RemoteTranscriptProps): ReactElement {
  const transcript = useWorkspaceSessionSelector(sessionId, selectTranscriptState);
  const historyLoading = useIsHistoryLoading(sessionId);
  const verbosityMode = parseAgentVerbosityMode(useSetting(AGENT_VERBOSITY_SETTING_KEY).value);
  const summaryMode = parseAgentSummaryMode(useSetting(AGENT_SUMMARY_MODE_SETTING_KEY).value);
  const compactMode = verbosityMode === "compact";
  const onFillGap = useCallback(
    (gapId: string, direction: HistoryGapFillDirection, shouldContinue: () => boolean) =>
      useWsSessionStore.getState().fillHistoryGap(sessionId, gapId, direction, {
        displayMode: { summaryMode, compactMode },
        shouldContinue,
      }),
    [compactMode, sessionId, summaryMode],
  );
  const isAgentWorking = status === "agent";
  const scroll = useAgentSessionScroll({
    blocks: transcript.blocks,
    conversationKey: sessionId,
    liveOutput: isAgentWorking,
    historyGaps: transcript.historyGaps,
    onFillGap,
  });
  const workingClock = useStableTurnClock(isAgentWorking ? turnClock : null);

  if (transcript.blocks.length === 0 && !isAgentWorking) {
    if (historyLoading) return <TranscriptLoading />;
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-4">
        <AgentSessionHistoryFailure sessionId={sessionId} variant="empty" />
      </div>
    );
  }
  return (
    <>
      <AgentSessionHistoryFailure sessionId={sessionId} variant="notice" />
      <div {...STREAM_DISSOLVE_PROPS} className="min-h-0 flex-1 px-4 pt-4 phone:pt-2">
        <StreamSessionProvider value={sessionId}>
          <AgentSessionStreamContent
            blocks={transcript.blocks}
            rootBlocks={transcript.rootBlocks}
            toolResultMap={transcript.toolResultMap}
            isAgentWorking={isAgentWorking}
            turnActive={status !== "idle"}
            lifecycle={isAgentWorking ? transcript.lifecycle : undefined}
            workingLabel={STATUS_BADGE.agent.label}
            workingClock={workingClock}
            scroll={scroll}
            historyPrependDisplayOffset={transcript.historyPrependDisplayOffset}
            historyGaps={transcript.historyGaps}
            verbosityMode={verbosityMode}
            summaryMode={summaryMode}
            searchEnabled={false}
            messageNavigator={null}
            // A full-page conversation, as a local one: its first rows paint
            // in the commit that mounts it, without waiting for the list's
            // animation frames (none run while the window is occluded).
            openingPreview
          />
        </StreamSessionProvider>
      </div>
    </>
  );
});
