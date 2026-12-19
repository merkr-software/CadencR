import type { AgentMessageOrigin } from "@/api/generated";
import { decodeXmlAttribute, parseSessionEnvelope } from "@/lib/session-envelope";
import { normalizeGateKind, type SessionGateKind } from "@/lib/session-gate";
import { isSessionReplyStatus, type SessionReplyStatus } from "@/lib/session-reply";

/** `agent_message_origins.note` of a gate relayed from another machine. */
const GATE_NOTE = "mesh_follow_gate";
/** `agent_message_origins.note` of a turn end relayed from another machine. */
const REPLY_NOTE = "mesh_follow_reply";

/** The followed conversation on another machine an envelope comes from. */
export interface RemoteSessionOrigin {
  nodeId: string;
  machineName: string;
  sessionUuid: string;
  conversationUuid: string;
  title?: string;
}

export interface RemoteSessionGate extends RemoteSessionOrigin {
  kind: SessionGateKind;
  requestId: string;
  payload: unknown;
}

export interface RemoteSessionReply extends RemoteSessionOrigin {
  status: SessionReplyStatus;
  body: string;
}

function relayedBy(origin: AgentMessageOrigin | null | undefined, note: string): boolean {
  return origin?.originKind === "system_generated" && origin.note === note;
}

function remoteOrigin(attributes: Record<string, string>): RemoteSessionOrigin | null {
  const text = (key: string): string | undefined => decodeXmlAttribute(attributes[key]);
  const nodeId = text("from-node");
  const sessionUuid = text("from-session-uuid");
  const conversationUuid = text("from-conversation-uuid");
  if (!nodeId || !sessionUuid || !conversationUuid) return null;
  return {
    nodeId,
    machineName: text("from-machine") ?? nodeId,
    sessionUuid,
    conversationUuid,
    title: text("from-feature-title"),
  };
}

/** A `<cadencr-gate>` the service relayed from a conversation on another machine. */
export function parseRemoteSessionGate(
  content: string,
  origin: AgentMessageOrigin | null | undefined,
): RemoteSessionGate | null {
  if (!relayedBy(origin, GATE_NOTE)) return null;
  const envelope = parseSessionEnvelope(content, "cadencr-gate");
  if (!envelope) return null;
  const from = remoteOrigin(envelope.attributes);
  const requestId = decodeXmlAttribute(envelope.attributes["request-id"]);
  if (!from || !requestId) return null;
  try {
    const payload: unknown = JSON.parse(envelope.body);
    return {
      ...from,
      kind: normalizeGateKind(envelope.attributes.kind ?? "", payload),
      requestId,
      payload,
    };
  } catch {
    // A body that is not JSON is not a gate this machine wrote.
    return null;
  }
}

/** A `<cadencr-reply>` the service relayed from a conversation on another machine. */
export function parseRemoteSessionReply(
  content: string,
  origin: AgentMessageOrigin | null | undefined,
): RemoteSessionReply | null {
  if (!relayedBy(origin, REPLY_NOTE)) return null;
  const envelope = parseSessionEnvelope(content, "cadencr-reply");
  if (!envelope) return null;
  const from = remoteOrigin(envelope.attributes);
  const status = envelope.attributes.status;
  if (!from || !isSessionReplyStatus(status)) return null;
  return { ...from, status, body: envelope.body };
}
