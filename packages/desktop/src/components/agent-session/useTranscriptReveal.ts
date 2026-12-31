import { useContext, useEffect, useRef } from "react";
import { toast } from "@/lib/toast";
import type { TranscriptScroll } from "@/components/transcript-list/transcript-scroll";
import { toastError } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";
import {
  isFreshRequest,
  takeTranscriptReveal,
  useTranscriptRevealStore,
  type TranscriptRevealRequest,
} from "@/stores/view-request-store";
import { blockMessageDbId } from "@/stores/ws-message-identity";
import type { AgentBlockData } from "@/types/agent-block";
import type { DisplayItem } from "@/types/agent-stream";
import { useAgentSessionContext } from "./agent-session-context";
import { jumpToRow } from "./message-navigator-scroll";
import { SubagentLinkContext } from "./subagent-reveal";

/** A message that was loaded has its row in the next render. */
const ROW_SHOWN_WITHIN_MS = 1_000;

/** What flashes on arrival: the object itself, else its whole message. */
const MESSAGE_FLASH = ["[data-visual]", "[data-cadencr-ui]", ":scope > *"] as const;

function holdsMessage(block: AgentBlockData, messageId: number): boolean {
  return (
    blockMessageDbId(block) === messageId ||
    (block.childBlocks?.some((child) => holdsMessage(child, messageId)) ?? false)
  );
}

/**
 * Key of the row that shows a stored message: its own, or the one it is folded
 * in (a flow, a finished turn's summary, a sub-agent's card).
 */
export function findMessageRow(items: readonly DisplayItem[], messageId: number): string | null {
  const row = items.find((item) => {
    if (item.kind === "block") return holdsMessage(item.block, messageId);
    return item.kind === "flow" && item.blocks.some((block) => holdsMessage(block, messageId));
  });
  return row?.key ?? null;
}

/**
 * Answers "show this in the conversation" (`requestTranscriptReveal`): brings
 * the message or the sub-agent's card into view. A message still in unloaded
 * history is loaded first (`loadMessage`), then shown once it has its row.
 */
export function useTranscriptReveal({
  items,
  transcript,
  loadMessage,
}: {
  items: readonly DisplayItem[];
  transcript: TranscriptScroll;
  loadMessage: ((messageId: number) => Promise<boolean>) | null;
}): void {
  const { featureId } = useAgentSessionContext();
  const cards = useContext(SubagentLinkContext)?.cards;
  const request = useTranscriptRevealStore((state) =>
    featureId !== null && state.request?.featureId === featureId ? state.request : null,
  );
  /** The request whose message is being loaded: asked for once. */
  const loading = useRef<TranscriptRevealRequest | null>(null);

  useEffect(() => {
    if (!request) return;
    if (!isFreshRequest(request)) {
      takeTranscriptReveal(request);
      return;
    }
    const { target } = request;
    if (target.kind === "subagent") {
      takeTranscriptReveal(request);
      if (!cards?.reveal(target.toolUseId)) toast.info(cardNotLoaded());
      return;
    }
    const rowKey = findMessageRow(items, target.messageId);
    if (rowKey !== null) {
      takeTranscriptReveal(request);
      jumpToRow({ transcript, rowKey, flashSelectors: MESSAGE_FLASH });
      return;
    }
    if (loading.current === request) return;
    loading.current = request;
    const giveUp = (report: () => void): void => {
      if (useTranscriptRevealStore.getState().request !== request) return;
      takeTranscriptReveal(request);
      report();
    };
    Promise.resolve(loadMessage?.(target.messageId) ?? false).then(
      (found) => {
        if (!found) giveUp(() => toast.info(messageNotLoaded()));
        else setTimeout(() => giveUp(() => toast.info(messageNotShown())), ROW_SHOWN_WITHIN_MS);
      },
      (error: unknown) => giveUp(() => toastError(error, messageLoadFailed())),
    );
  }, [cards, items, loadMessage, request, transcript]);
}

function cardNotLoaded(): string {
  return translateUi(
    "conversation.composer.runningAgents.cardNotLoaded",
    "That agent's card is not in the loaded conversation yet.",
  );
}

function messageNotLoaded(): string {
  return translateUi(
    "conversation.stream.useMessageNavigator.thatMessageIsNoLongerInThe",
    "That message is no longer in the conversation.",
  );
}

function messageNotShown(): string {
  return translateUi(
    "conversation.stream.transcriptReveal.notShown",
    "The way this conversation is displayed leaves that message out.",
  );
}

function messageLoadFailed(): string {
  return translateUi(
    "conversation.stream.useMessageNavigator.couldNotLoadThatMessage",
    "Could not load that message",
  );
}
