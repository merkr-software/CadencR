import { memo, useCallback, type ReactElement } from "react";
import { useAgentSessionContext } from "@/components/agent-session/agent-session-context";
import { SessionGateCard, type SessionGateCardState } from "@/components/SessionGateCard";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useOpenRemoteConversation } from "@/lib/mesh/remote-conversation-route";
import { type RemoteFollowLookup, useRemoteFollow } from "@/lib/mesh/remote-follow";
import type { RemoteSessionGate } from "@/lib/session-remote-envelope";

/** Pending while that machine still lists it, as this machine last heard. */
function gateState(lookup: RemoteFollowLookup, requestId: string): SessionGateCardState {
  if (lookup.follow)
    return lookup.follow.pending_gates.includes(requestId) ? "pending" : "resolved";
  return lookup.isLoading ? "pending" : "unknown";
}

/**
 * A gate of a conversation this one follows on another machine. It stays
 * pending while that machine still lists it: answered from here, or there,
 * it turns resolved.
 */
export const RemoteSessionGateBlock = memo(function RemoteSessionGateBlock({
  gate,
}: {
  gate: RemoteSessionGate;
}): ReactElement {
  const { t } = useUiTranslation();
  const openRemote = useOpenRemoteConversation();
  const { featureId } = useAgentSessionContext();
  const lookup = useRemoteFollow(featureId, gate.nodeId, gate.sessionUuid);
  const open = useCallback(
    (): void => openRemote({ nodeId: gate.nodeId, uuid: gate.conversationUuid }),
    [gate.conversationUuid, gate.nodeId, openRemote],
  );
  const title =
    gate.title ?? t("conversation.composer.remoteSessionGate.untitled", "Untitled conversation");
  return (
    <SessionGateCard
      gate={gate}
      state={gateState(lookup, gate.requestId)}
      link={{
        onOpen: open,
        title: t(
          "conversation.composer.remoteSessionGate.openOnMachine",
          "Open the conversation on {{machine}}",
          { machine: gate.machineName },
        ),
        label: (
          <>
            <span className="max-w-64 truncate">{title}</span>
            <span className="shrink-0 text-muted-foreground">
              {t("conversation.spawnedSessionBlock.onMachine", "On {{machine}}", {
                machine: gate.machineName,
              })}
            </span>
          </>
        ),
      }}
    />
  );
});
