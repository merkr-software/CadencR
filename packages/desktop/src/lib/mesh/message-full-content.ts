import {
  getGetMessageFullContentQueryKey,
  getMessageFullContent,
  type MessageFullContentResponse,
} from "@/api/generated";
import { requireMachineClient } from "@/lib/mesh/machine-registry";

interface FullContentQuery {
  queryKey: readonly unknown[];
  queryFn: (context: { signal: AbortSignal }) => Promise<MessageFullContentResponse>;
}

/**
 * Where a transcript message's full content is read: this machine's service,
 * or, for a conversation shown from another machine (`useMachineScope`), that
 * machine, whose message ids are its own (cached apart).
 */
export function messageFullContentQuery(
  machine: string | null,
  messageId: number,
): FullContentQuery {
  const localKey = getGetMessageFullContentQueryKey(messageId);
  if (!machine) {
    return {
      queryKey: localKey,
      queryFn: ({ signal }) => getMessageFullContent(messageId, signal),
    };
  }
  return {
    queryKey: ["mesh", machine, ...localKey],
    queryFn: ({ signal }) =>
      requireMachineClient(machine).get<MessageFullContentResponse>(
        `/api/sessions/messages/${messageId}/full`,
        { signal },
      ),
  };
}
