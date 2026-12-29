import { type UiTranslator, useUiTranslation } from "@/lib/i18n/ui";
import { memo, useMemo, type ReactElement } from "react";
import { ArrowUpRight, CircleAlert, Loader2, MessagesSquare, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AgentImageScope } from "@/components/AgentMarkdownImage";
import { AgentStreamItem } from "@/components/agent-session/AgentStreamItem";
import { CompactFlowRow } from "@/components/agent-session/CompactFlowRow";
import { useStreamingBlockId } from "@/hooks/useStreamingBlockId";
import { flowStreamingBlockId, liveDisplayItemKey } from "@/lib/agent-stream-display";
import { useAgentStreamRows } from "@/components/useAgentStreamData";
import { VisualCarrierIndexProvider } from "@/components/visuals/visual-carrier-index";
import { useStickToBottom } from "@/hooks/useStickToBottom";
import { wsSessionIdFromFeature } from "@/lib/ws-session-id";
import { useSessionStatus } from "@/stores/session-status-selectors";
import { useSideConversations, type SideConversation } from "@/stores/side-conversation-store";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { NO_HISTORY_GAPS } from "@/stores/ws-history-gaps";
import type { LiveAgentStatus } from "@/types/agent";
import { StackSection } from "@/components/composer/ComposerStack";
import { withoutBrief } from "./side-conversation-blocks";
import { useSideConversationActions } from "./useSideConversationActions";
import { useSideConversationSession } from "./useSideConversationSession";

interface SideConversationsProps {
  sourceSessionId: number;
  cwd: string;
}

/**
 * The side questions asked from this conversation (`/cadencr:side`), sections
 * of the composer card's stack: each a temporary mini-conversation that
 * answers next to the thread without entering it, until the user keeps it as
 * a thread of its own or closes it.
 */
export const SideConversations = memo(function SideConversations({
  sourceSessionId,
  cwd,
}: SideConversationsProps): ReactElement | null {
  const conversations = useSideConversations(sourceSessionId);
  if (conversations.length === 0) return null;
  return (
    <>
      {conversations.map((conversation) => (
        <SideConversationPanel
          key={conversation.featureId}
          sourceSessionId={sourceSessionId}
          conversation={conversation}
          cwd={cwd}
        />
      ))}
    </>
  );
});

/** Where the answer stands, after the question on the folded line. */
function summaryState(status: LiveAgentStatus, t: UiTranslator): string {
  switch (status) {
    case "agent":
      return t("conversation.sideConversations.answeringSummary", "answering…");
    case "question":
      return t("conversation.sideConversations.waitingSummary", "waiting for you");
    case "idle":
      return t("conversation.sideConversations.answeredSummary", "answered");
  }
}

/** The header and actions; the streamed answer re-renders on its own. */
const SideConversationPanel = memo(function SideConversationPanel({
  sourceSessionId,
  conversation,
  cwd,
}: {
  sourceSessionId: number;
  conversation: SideConversation;
  cwd: string;
}): ReactElement {
  const { t } = useUiTranslation();
  const status = useSessionStatus(conversation.sessionId)?.status ?? "idle";
  const live = status !== "idle";
  const wsSessionId = wsSessionIdFromFeature(conversation.featureId);
  // A live agent can only be stopped once this window has joined its session.
  const joined = useWsSessionStore(
    (state) => (state.sessions[wsSessionId]?.serverSessionId ?? "") !== "",
  );
  const actions = useSideConversationActions(sourceSessionId, conversation, live);
  return (
    <StackSection
      tone="side"
      label={t("conversation.sideConversations.sideQuestionLabel", "Side question: {{question}}", {
        question: conversation.question,
      })}
      data-side-conversation
      icon={<MessagesSquare />}
      title={t("conversation.sideConversations.sideQuestion", "Side question")}
      hint={<span title={conversation.question}>{conversation.question}</span>}
      headerClassName="pr-0"
      summary={`${conversation.question} · ${summaryState(status, t)}`}
      actions={
        <>
          <Button
            variant="ghost"
            size="xs"
            className="shrink-0 text-muted-foreground"
            title={t(
              "conversation.sideConversations.keepItAsAConversationOfIts",
              "Keep it as a conversation of its own, listed in the sidebar",
            )}
            onClick={() => void actions.keep()}
            disabled={actions.keeping}
          >
            {actions.keeping ? (
              <Loader2 className="size-3 animate-spin" aria-hidden />
            ) : (
              <ArrowUpRight className="size-3" aria-hidden />
            )}
            {t("conversation.sideConversations.keepAsThread", "Keep as thread")}
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            className="size-6 shrink-0 text-muted-foreground"
            aria-label={
              live
                ? t(
                    "conversation.sideConversations.stopAndCloseTheSideQuestion",
                    "Stop and close the side question",
                  )
                : t(
                    "conversation.sideConversations.closeTheSideQuestion",
                    "Close the side question",
                  )
            }
            title={
              live
                ? joined
                  ? t("conversation.sideConversations.stopAndClose", "Stop and close")
                  : t("conversation.sideConversations.connecting", "Connecting…")
                : t("conversation.sideConversations.close", "Close")
            }
            onClick={actions.close}
            disabled={live && !joined}
          >
            <X className="size-3.5" />
          </Button>
        </>
      }
    >
      <SideAnswer featureId={conversation.featureId} cwd={cwd} status={status} />
    </StackSection>
  );
});

function SideAnswer({
  featureId,
  cwd,
  status,
}: {
  featureId: number;
  cwd: string;
  status: LiveAgentStatus;
}): ReactElement {
  const working = status === "agent";
  const { ws, persistedLoaded } = useSideConversationSession(featureId, cwd, status !== "idle");
  const answerBlocks = useMemo(() => withoutBrief(ws.rootBlocks), [ws.rootBlocks]);
  const { visuals, displayBlocks, displayItems } = useAgentStreamRows(ws.blocks, {
    rootBlocks: answerBlocks,
    toolResultMap: ws.toolResultMap,
    summaryMode: true,
    turnActive: working,
    isStreaming: working,
    verbosityMode: "compact",
    historyGaps: NO_HISTORY_GAPS,
  });
  const streamingBlockId = useStreamingBlockId(displayBlocks, working);
  // A question or permission pause still holds the turn: its run stays live.
  const liveKey = liveDisplayItemKey(displayItems, status !== "idle");
  // Always on: a reply's markdown can still grow once the turn has ended.
  const { scrollRef, contentRef } = useStickToBottom(true);
  return (
    <div
      ref={scrollRef}
      data-rich-copy="true"
      className="max-h-[min(40vh,22rem)] min-h-0 overflow-y-auto rounded-md bg-background/60 px-2.5 py-1"
    >
      <div ref={contentRef}>
        <VisualCarrierIndexProvider value={visuals}>
          <AgentImageScope featureId={featureId}>
            {displayItems.map((item) =>
              item.kind === "gap" || item.kind === "launch" ? null : item.kind === "flow" ? (
                <CompactFlowRow
                  key={item.key}
                  blocks={item.blocks}
                  basePath={cwd}
                  toolResultMap={ws.toolResultMap}
                  streamingBlockId={flowStreamingBlockId(item.blocks, streamingBlockId)}
                  live={item.key === liveKey}
                  spaceBelow={item.spaceBelow}
                />
              ) : (
                <AgentStreamItem
                  key={item.key}
                  block={item.block}
                  isStreaming={streamingBlockId === item.block.id}
                  basePath={cwd}
                  toolResultMap={ws.toolResultMap}
                  verbosityMode="compact"
                  spaceBelow={item.spaceBelow}
                />
              ),
            )}
          </AgentImageScope>
        </VisualCarrierIndexProvider>
        <SideAnswerStatus
          status={status}
          loaded={persistedLoaded}
          empty={displayItems.length === 0}
        />
      </div>
    </div>
  );
}

function SideAnswerStatus({
  status,
  loaded,
  empty,
}: {
  status: LiveAgentStatus;
  loaded: boolean;
  empty: boolean;
}): ReactElement | null {
  const { t } = useUiTranslation();
  if (status === "question") {
    return (
      <p className="flex items-center gap-1.5 py-1 text-xs text-muted-foreground">
        <CircleAlert className="size-3.5 shrink-0 text-[var(--acc-yellow)]" aria-hidden />
        {t(
          "conversation.sideConversations.theSideAgentIsWaitingForYouKeepItAsAThreadToAnswerIt",
          "The side agent is waiting for you. Keep it as a thread to answer it.",
        )}
      </p>
    );
  }
  if (loaded && status === "idle") {
    return empty ? (
      <p className="py-1 text-xs text-muted-foreground">
        {t(
          "conversation.sideConversations.noAnswerYetKeepItAsA",
          "No answer yet. Keep it as a thread to see the whole conversation.",
        )}
      </p>
    ) : null;
  }
  return (
    <p className="flex items-center gap-1.5 py-1 text-xs text-muted-foreground" role="status">
      <Loader2 className="size-3 animate-spin" aria-hidden />
      {empty
        ? t("conversation.sideConversations.readingTheConversation", "Reading the conversation…")
        : t("conversation.sideConversations.answering", "Answering…")}
    </p>
  );
}
