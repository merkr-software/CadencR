interface SyntheticBlockIdState {
  counter: number;
}

export function nextSyntheticBlockId(state: SyntheticBlockIdState, prefix = "ws"): string {
  state.counter += 1;
  return `${prefix}-${state.counter}`;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object";
}

export interface StreamContext {
  model: string | null;
  contentBlockIds: Map<number, string>;
  parentToolUseId: string | null;
  /** Provider id of the message streamed last, by parent; absent when it gives none. */
  messageIds: Map<string | null, string>;
}

export type StreamSessionId = string | symbol;

const DEFAULT_STREAM_SESSION_ID: StreamSessionId = Symbol("default-stream-session");

export function getStreamSessionId(msg: Record<string, unknown>): StreamSessionId {
  return typeof msg.session_id === "string" ? msg.session_id : DEFAULT_STREAM_SESSION_ID;
}

export function getOrCreateStreamContext(
  state: { streams: Map<StreamSessionId, StreamContext> },
  streamSessionId: StreamSessionId,
): StreamContext {
  const existing = state.streams.get(streamSessionId);
  if (existing) {
    return existing;
  }

  const created: StreamContext = {
    model: null,
    contentBlockIds: new Map(),
    parentToolUseId: null,
    messageIds: new Map(),
  };
  state.streams.set(streamSessionId, created);
  return created;
}
