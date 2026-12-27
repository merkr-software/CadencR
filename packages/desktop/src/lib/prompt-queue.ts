import {
  deleteSessionQueuedPrompt,
  enqueueSessionPrompt,
  getListSessionPromptQueueQueryKey,
  listSessionPromptQueue,
  sendSessionQueuedPromptNow,
  updateSessionQueuedPrompt,
  type QueuedPrompt,
} from "@/api/generated";
import {
  invalidateMachinePromptQueue,
  machinePromptQueue,
  machinePromptQueueKey,
} from "@/lib/mesh/machine-prompt-queue";
import { requireMachineClient } from "@/lib/mesh/machine-registry";
import { queryClient } from "@/lib/queryClient";
import { remoteSessionNode } from "@/stores/ws-session-targets";

/** Re-fetch one session's queued prompts, or every session's when unknown. */
export function invalidatePromptQueue(sessionId: number | undefined): void {
  if (sessionId !== undefined) {
    void queryClient.invalidateQueries({ queryKey: getListSessionPromptQueueQueryKey(sessionId) });
    return;
  }
  void queryClient.invalidateQueries({
    predicate: (query) =>
      typeof query.queryKey[0] === "string" && query.queryKey[0].endsWith("/prompt-queue"),
  });
}

/**
 * Where a session's queue lives: this machine's service, or the machine a
 * remote conversation runs on (its own session id, through its client).
 */
export type PromptQueueTarget =
  | { kind: "local"; sessionId: number }
  | { kind: "machine"; nodeId: string; sessionId: number };

/** The queue's reads and changes on its machine. Every change is confirmed there first. */
export interface PromptQueueTransport {
  queryKey: readonly unknown[];
  list: (signal?: AbortSignal) => Promise<QueuedPrompt[]>;
  /** `messageUuid` names the user's intent: a retry with it never queues twice. */
  enqueue: (content: string, messageUuid: string) => Promise<QueuedPrompt>;
  update: (id: number, content: string) => Promise<unknown>;
  remove: (id: number) => Promise<unknown>;
  sendNow: (id: number) => Promise<unknown>;
  invalidate: () => void;
}

export function promptQueueTransport(target: PromptQueueTarget): PromptQueueTransport {
  const { sessionId } = target;
  if (target.kind === "local") {
    return {
      queryKey: getListSessionPromptQueueQueryKey(sessionId),
      list: (signal) => listSessionPromptQueue(sessionId, signal),
      enqueue: (content, messageUuid) =>
        enqueueSessionPrompt(sessionId, { content, message_uuid: messageUuid }),
      update: (id, content) => updateSessionQueuedPrompt(sessionId, id, { content }),
      remove: (id) => deleteSessionQueuedPrompt(sessionId, id),
      sendNow: (id) => sendSessionQueuedPromptNow(sessionId, id),
      invalidate: () => invalidatePromptQueue(sessionId),
    };
  }
  const { nodeId } = target;
  const queryKey = machinePromptQueueKey(nodeId, sessionId);
  // Resolved per call: the machine's client changes with a new token or URL.
  const client = () => requireMachineClient(nodeId);
  return {
    queryKey,
    list: (signal) => machinePromptQueue.list(client(), sessionId, signal),
    enqueue: (content, messageUuid) =>
      machinePromptQueue.enqueue(client(), sessionId, content, messageUuid),
    update: (id, content) => machinePromptQueue.update(client(), sessionId, id, content),
    remove: (id) => machinePromptQueue.remove(client(), sessionId, id),
    sendNow: (id) => machinePromptQueue.sendNow(client(), sessionId, id),
    invalidate: () => invalidateMachinePromptQueue(nodeId, sessionId),
  };
}

/** One key per queue, for state kept outside React: two machines' session ids never meet. */
export function promptQueueTargetKey(target: PromptQueueTarget): string {
  return target.kind === "machine"
    ? `${target.nodeId}:${target.sessionId}`
    : `local:${target.sessionId}`;
}

/**
 * The composer's queue: its session's on this machine, or, for a conversation
 * of another machine (a `ws-remote-*` session), its session's there.
 */
export function promptQueueTargetFor(
  wsSessionId: string | undefined,
  sessionId: number | undefined,
  machineSessionId: number | undefined,
): PromptQueueTarget | null {
  const nodeId = wsSessionId ? remoteSessionNode(wsSessionId) : null;
  if (nodeId !== null) {
    return machineSessionId === undefined
      ? null
      : { kind: "machine", nodeId, sessionId: machineSessionId };
  }
  return sessionId === undefined ? null : { kind: "local", sessionId };
}
