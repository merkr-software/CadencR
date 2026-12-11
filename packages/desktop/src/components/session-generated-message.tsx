import type { ReactElement } from "react";
import type { AgentMessageOrigin } from "@/api/generated";
import { RemoteSessionGateBlock } from "@/components/RemoteSessionGateBlock";
import { RemoteSessionReplyBlock } from "@/components/RemoteSessionReplyBlock";
import { SessionGateBlock } from "@/components/SessionGateBlock";
import { SessionReplyBlock } from "@/components/SessionReplyBlock";
import { parseGeneratedSessionGate } from "@/lib/session-gate";
import { parseRemoteSessionGate, parseRemoteSessionReply } from "@/lib/session-remote-envelope";
import { parseGeneratedSessionReply, type SessionReplyEnvelope } from "@/lib/session-reply";

export function renderGeneratedSessionMessage(
  content: string,
  origin: AgentMessageOrigin | null | undefined,
  replyOverride: SessionReplyEnvelope | null | undefined,
): ReactElement | null {
  const reply =
    replyOverride === undefined ? parseGeneratedSessionReply(content, origin) : replyOverride;
  if (reply) return <SessionReplyBlock reply={reply} />;
  const gate = parseGeneratedSessionGate(content, origin);
  if (gate) return <SessionGateBlock gate={gate} />;
  // Relayed by this machine's follow of a conversation on another machine.
  const remoteReply = parseRemoteSessionReply(content, origin);
  if (remoteReply) return <RemoteSessionReplyBlock reply={remoteReply} />;
  const remoteGate = parseRemoteSessionGate(content, origin);
  return remoteGate ? <RemoteSessionGateBlock gate={remoteGate} /> : null;
}
