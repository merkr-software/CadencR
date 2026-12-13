import { memo, useCallback, type ReactElement } from "react";
import { SessionReplyCard, SessionReplyResponderLink } from "@/components/SessionReplyCard";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useOpenRemoteConversation } from "@/lib/mesh/remote-conversation-route";
import type { RemoteSessionReply } from "@/lib/session-remote-envelope";

/** The end of a turn of a conversation this one follows on another machine. */
export const RemoteSessionReplyBlock = memo(function RemoteSessionReplyBlock({
  reply,
}: {
  reply: RemoteSessionReply;
}): ReactElement {
  const { t } = useUiTranslation();
  const openRemote = useOpenRemoteConversation();
  const isFailed = reply.status === "failed";
  const isWaiting = reply.status === "waiting";
  const open = useCallback(
    (): void => openRemote({ nodeId: reply.nodeId, uuid: reply.conversationUuid }),
    [openRemote, reply.conversationUuid, reply.nodeId],
  );
  return (
    <SessionReplyCard
      subject={t("conversation.stream.remoteSessionReply.subject", "Session on {{machine}}", {
        machine: reply.machineName,
      })}
      outcome={
        isFailed
          ? t("conversation.stream.sessionReplyBlock.failed", "failed")
          : isWaiting
            ? t("conversation.stream.sessionReplyBlock.replied", "replied")
            : t("conversation.stream.sessionReplyBlock.completed", "completed")
      }
      isFailed={isFailed}
      isWaiting={isWaiting}
      body={reply.body}
      responder={
        <SessionReplyResponderLink
          label={
            reply.title
              ? `“${reply.title}”`
              : t("conversation.composer.remoteSessionGate.untitled", "Untitled conversation")
          }
          onOpen={open}
          title={t(
            "conversation.composer.remoteSessionGate.openOnMachine",
            "Open the conversation on {{machine}}",
            { machine: reply.machineName },
          )}
        />
      }
    />
  );
});
