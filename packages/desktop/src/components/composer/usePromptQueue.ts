import { translateUi } from "@/lib/i18n/ui";
import { useCallback, useMemo } from "react";
import { queryOptions, useMutation, useQuery } from "@tanstack/react-query";
import type { QueuedPrompt } from "@/api/generated";
import { toastError } from "@/lib/api-errors";
import {
  promptQueueTransport,
  type PromptQueueTarget,
  type PromptQueueTransport,
} from "@/lib/prompt-queue";

const EMPTY: QueuedPrompt[] = [];
const NO_QUEUE = ["prompt-queue", "none"] as const;

export interface PromptQueueApi {
  /** False when the conversation has no DB session yet (nothing to queue on). */
  available: boolean;
  items: QueuedPrompt[];
  /** The composer owns the intent and handles an unconfirmed response. */
  enqueue: (content: string, messageUuid: string) => Promise<QueuedPrompt>;
  /** The rest resolve to whether the server accepted the change (a refusal is toasted). */
  update: (id: number, content: string) => Promise<boolean>;
  remove: (id: number) => Promise<boolean>;
  sendNow: (id: number) => Promise<boolean>;
  /** A queue request is in flight. */
  busy: boolean;
}

interface EnqueueRequest {
  queue: PromptQueueTransport;
  content: string;
  messageUuid: string;
}

/** Same target, same identity: the hooks below key their callbacks on it. */
function useQueueTransport(target: PromptQueueTarget | null) {
  const kind = target?.kind;
  const sessionId = target?.sessionId;
  const nodeId = target?.kind === "machine" ? target.nodeId : undefined;
  return useMemo(() => {
    if (sessionId === undefined) return null;
    return promptQueueTransport(
      kind === "machine" && nodeId !== undefined
        ? { kind: "machine", nodeId, sessionId }
        : { kind: "local", sessionId },
    );
  }, [kind, nodeId, sessionId]);
}

const hasPendingPrompt = (items: QueuedPrompt[]): boolean =>
  items.some((item) => item.status === "pending" || item.status === "delivering");

const queueQuery = (transport: PromptQueueTransport | null) =>
  queryOptions({
    queryKey: transport?.queryKey ?? NO_QUEUE,
    queryFn: ({ signal }) => (transport ? transport.list(signal) : Promise.resolve(EMPTY)),
    enabled: transport !== null,
  });

/** Whether a message waits to go out; also true while that is unknown. */
export function useHasQueuedPrompt(target: PromptQueueTarget | null): boolean {
  const transport = useQueueTransport(target);
  const { data = true } = useQuery({ ...queueQuery(transport), select: hasPendingPrompt });
  return data;
}

/**
 * A session's prompts queued for after the current turn: the user's own, then
 * those other conversations' agents queued for it. The list is the server's,
 * on the machine the session runs on (`PromptQueueTarget`): every change is
 * confirmed there (and re-broadcast as `prompt_queue_changed`) before it
 * shows, never applied optimistically.
 */
export function usePromptQueue(
  target: PromptQueueTarget | null,
  featureId?: number,
): PromptQueueApi {
  const transport = useQueueTransport(target);
  const available = transport !== null;
  const list = useQuery(queueQuery(transport));
  // `mutateAsync` is stable, so the callbacks (and the editor's key commands
  // downstream) don't rebuild on each streamed delta. One mutation serves
  // every change but the enqueue, whose queued prompt the composer reads.
  const { mutateAsync, isPending: changing } = useMutation({
    mutationFn: (change: () => Promise<unknown>) => change(),
  });
  const { mutateAsync: enqueueAsync, isPending: enqueuing } = useMutation({
    mutationFn: ({ queue, content, messageUuid }: EnqueueRequest) =>
      queue.enqueue(content, messageUuid),
  });
  const busy = changing || enqueuing;

  // A confirmed change is re-broadcast as `prompt_queue_changed`, which
  // refetches the list; only a refusal needs a refetch here, since the queue
  // may have moved under us (e.g. the item was already delivered).
  const run = useCallback(
    async (action: (queue: NonNullable<typeof transport>) => Promise<unknown>, failure: string) => {
      if (!transport) return false;
      try {
        await mutateAsync(() => action(transport));
        return true;
      } catch (error) {
        toastError(error, failure, { featureId });
        transport.invalidate();
        return false;
      }
    },
    [featureId, mutateAsync, transport],
  );

  const enqueue = useCallback(
    (content: string, messageUuid: string): Promise<QueuedPrompt> => {
      if (!transport)
        return Promise.reject(
          new Error(
            translateUi(
              "conversation.composer.usePromptQueue.queueFailed",
              "Couldn't queue the message",
            ),
          ),
        );
      return enqueueAsync({ queue: transport, content, messageUuid });
    },
    [enqueueAsync, transport],
  );
  const update = useCallback(
    (promptId: number, content: string) =>
      run(
        (queue) => queue.update(promptId, content),
        translateUi(
          "conversation.composer.usePromptQueue.updateFailed",
          "Couldn't update the queued message",
        ),
      ),
    [run],
  );
  const remove = useCallback(
    (promptId: number) =>
      run(
        (queue) => queue.remove(promptId),
        translateUi(
          "conversation.composer.usePromptQueue.removeFailed",
          "Couldn't remove the queued message",
        ),
      ),
    [run],
  );
  const sendNow = useCallback(
    (promptId: number) =>
      run(
        (queue) => queue.sendNow(promptId),
        translateUi(
          "conversation.composer.usePromptQueue.sendFailed",
          "Couldn't send the queued message",
        ),
      ),
    [run],
  );

  return useMemo(
    () => ({
      available,
      items: list.data ?? EMPTY,
      enqueue,
      update,
      remove,
      sendNow,
      busy,
    }),
    [available, busy, enqueue, list.data, remove, sendNow, update],
  );
}
