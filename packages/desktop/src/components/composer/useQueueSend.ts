import { isAxiosError } from "axios";
import type { ToastScope } from "@/lib/toast/types";
import { toastError } from "@/lib/api-errors";
import {
  promptQueueTargetKey,
  promptQueueTransport,
  type PromptQueueTarget,
} from "@/lib/prompt-queue";
import { translateUi } from "@/lib/i18n/ui";
import { useCallback, useMemo } from "react";
import { toast } from "@/lib/toast";
import type { SendFn } from "../agent-prompt-send";
import { usePromptQueue, type PromptQueueApi } from "./usePromptQueue";

interface UseQueueSendArgs {
  queueTarget: PromptQueueTarget | null;
  isRunning: boolean;
  steeringAcknowledged: boolean | undefined;
  draft: string;
  /** Draft text has content and the bar accepts input. */
  canSend: boolean;
  /** Live synchronous block check (e.g. a virtual skill preference save in flight). */
  isBlocked?: () => boolean;
  isShellCommandMode: boolean;
  attachmentCount: number;
  /** Where what goes wrong with the queue is reported. */
  featureId: number | undefined;
  textRef: { current: string };
  runSend: (send: SendFn, trimmed: string) => Promise<void>;
  /** Appends the context tray to whatever is sent (see `useContextualSend`). */
  withContext: (send: SendFn) => SendFn;
  /** The plain-Enter path (send, or steer while the agent works). */
  handleEnterSend: () => boolean;
}

// Only unresolved submissions survive a composer remount. A user edit starts
// a new intent, even if they later type the same words again.
interface QueueIntent {
  draft: string;
  content: string;
  messageUuid: string;
}
// Keyed by `promptQueueTargetKey`: a queue on another machine has its own.
const unresolved = new Map<string, QueueIntent>();

/** Lexical can report the restored draft after the send runner has settled. */
export function discardEditedQueueIntent(target: PromptQueueTarget | null, text: string): void {
  if (target == null) return;
  const key = promptQueueTargetKey(target);
  const intent = unresolved.get(key);
  if (intent && intent.draft !== text) unresolved.delete(key);
}

async function submit(
  target: PromptQueueTarget,
  draft: string,
  content: string,
  enqueue: PromptQueueApi["enqueue"],
  scope: ToastScope,
): Promise<void> {
  const key = promptQueueTargetKey(target);
  const prior = unresolved.get(key);
  const intent =
    prior?.draft === draft && prior.content === content
      ? prior
      : { draft, content, messageUuid: crypto.randomUUID() };
  unresolved.set(key, intent);
  try {
    await enqueue(content, intent.messageUuid);
    if (unresolved.get(key) === intent) unresolved.delete(key);
    // Replays do not broadcast a second change.
    if (prior === intent) promptQueueTransport(target).invalidate();
  } catch (error) {
    promptQueueTransport(target).invalidate();
    const status = isAxiosError(error) ? error.response?.status : undefined;
    if (status && status >= 400 && status < 500 && status !== 408) {
      // Refusing a retry (e.g. expired credentials) says nothing about the
      // earlier attempt whose response was lost.
      if (prior !== intent && unresolved.get(key) === intent) unresolved.delete(key);
      toastError(
        error,
        translateUi(
          "conversation.composer.usePromptQueue.queueFailed",
          "Couldn't queue the message",
        ),
        scope,
      );
    } else {
      toast.error(
        translateUi(
          "conversation.composer.usePromptQueue.unconfirmed",
          "Queue request unconfirmed. Retry the unchanged draft to avoid sending it twice.",
        ),
        { scope },
      );
    }
    throw error;
  }
}

/**
 * "Queue for after this turn": ⌘/Ctrl+Enter or the send menu while the agent
 * works. Goes through the same send runner as Enter, so the draft clears at
 * once and comes back on failure. Retry an unchanged draft via the queue
 * even if the original turn has since ended.
 */
export function useQueueSend({
  queueTarget,
  isRunning,
  steeringAcknowledged,
  draft,
  canSend,
  isBlocked,
  isShellCommandMode,
  attachmentCount,
  featureId,
  textRef,
  runSend,
  withContext,
  handleEnterSend,
}: UseQueueSendArgs) {
  const queue = usePromptQueue(queueTarget, featureId);
  const retry =
    queueTarget != null &&
    attachmentCount === 0 &&
    unresolved.get(promptQueueTargetKey(queueTarget))?.draft === draft;
  const canQueue = (isRunning || retry) && queue.available && canSend && !isShellCommandMode;
  const queuesOnEnter =
    retry || (isRunning && steeringAcknowledged === false && attachmentCount === 0);

  const handleQueue = useCallback((): void => {
    if (!canQueue || queueTarget == null || isBlocked?.()) return;
    if (attachmentCount > 0) {
      toast.info(
        translateUi(
          "conversation.composer.useQueueSend.noImages",
          "Images can't wait in the queue. Press Enter to send them to the agent now.",
        ),
      );
      return;
    }
    const trimmed = textRef.current.trim();
    void runSend(
      withContext((text) => submit(queueTarget, trimmed, text, queue.enqueue, { featureId })),
      trimmed,
    );
  }, [
    attachmentCount,
    canQueue,
    isBlocked,
    queue.enqueue,
    queueTarget,
    runSend,
    textRef,
    withContext,
    featureId,
  ]);

  const handleModEnterSend = useCallback((): boolean => {
    if (!isRunning && !retry) return handleEnterSend();
    handleQueue();
    return true;
  }, [handleEnterSend, handleQueue, isRunning, retry]);

  const handleEnterOrQueue = useCallback((): boolean => {
    if (!queuesOnEnter || !canQueue) return handleEnterSend();
    handleQueue();
    return true;
  }, [canQueue, handleEnterSend, handleQueue, queuesOnEnter]);

  return useMemo(
    () => ({
      canQueue,
      handleQueue,
      handleModEnterSend,
      queuesOnEnter,
      handleEnterSend: handleEnterOrQueue,
    }),
    [canQueue, handleModEnterSend, handleQueue, queuesOnEnter, handleEnterOrQueue],
  );
}
