import type { PromptQueueOkResponse, QueuedPrompt } from "@/api/generated";
import { queryClient } from "@/lib/queryClient";
import type { MachineClient } from "./machine-client";

/**
 * A session's prompt queue on another machine: the same routes as this
 * machine's (`/api/sessions/{id}/prompt-queue`), that machine's session id,
 * and a cache key scoped to it so two machines' session ids never meet.
 */
export function machinePromptQueueKey(nodeId: string, sessionId?: number): readonly unknown[] {
  return sessionId === undefined
    ? ["mesh", nodeId, "prompt-queue"]
    : ["mesh", nodeId, "prompt-queue", sessionId];
}

function queueUrl(sessionId: number, id?: number): string {
  const base = `/api/sessions/${sessionId}/prompt-queue`;
  return id === undefined ? base : `${base}/${id}`;
}

export const machinePromptQueue = {
  list: (client: MachineClient, sessionId: number, signal?: AbortSignal) =>
    client.get<QueuedPrompt[]>(queueUrl(sessionId), { signal }),
  enqueue: (client: MachineClient, sessionId: number, content: string, messageUuid: string) =>
    client.post<QueuedPrompt>(queueUrl(sessionId), { content, message_uuid: messageUuid }),
  update: (client: MachineClient, sessionId: number, id: number, content: string) =>
    client.patch<QueuedPrompt>(queueUrl(sessionId, id), { content }),
  remove: (client: MachineClient, sessionId: number, id: number) =>
    client.delete<PromptQueueOkResponse>(queueUrl(sessionId, id)),
  sendNow: (client: MachineClient, sessionId: number, id: number) =>
    client.post<PromptQueueOkResponse>(`${queueUrl(sessionId, id)}/send`, {}),
};

/**
 * The machine's `prompt_queue_changed` ping ({session_id}, or nothing after a
 * lag or a reconnect): re-fetch that session's queue, or all of the machine's.
 */
export function invalidateMachinePromptQueue(nodeId: string, sessionId: number | undefined): void {
  void queryClient.invalidateQueries({ queryKey: machinePromptQueueKey(nodeId, sessionId) });
}
