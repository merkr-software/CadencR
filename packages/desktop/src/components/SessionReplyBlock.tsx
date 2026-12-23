import { useUiTranslation } from "@/lib/i18n/ui";
import { memo, type ReactElement } from "react";
import {
  SessionReplyCard,
  sessionReplyOutcome,
  SessionReplyResponderLink,
} from "@/components/SessionReplyCard";
import { useScopedFeature } from "@/hooks/useScopedFeature";
import type { SessionReplyEnvelope } from "@/lib/session-reply";

interface SessionReplyBlockProps {
  reply: SessionReplyEnvelope;
}

export const SessionReplyBlock = memo(function SessionReplyBlock({
  reply,
}: SessionReplyBlockProps): ReactElement {
  const { t } = useUiTranslation();
  const needsFeatureLookup = !reply.responderFeatureTitle || reply.responderProjectId === undefined;
  const featureQuery = useScopedFeature(reply.responderFeatureId, {
    enabled: needsFeatureLookup,
    fallbackProjectId: reply.responderProjectId,
  });
  const subject =
    reply.link === "spawned"
      ? t("conversation.stream.sessionReplyBlock.spawnedSession", "Spawned session")
      : t("conversation.stream.sessionReplyBlock.session", "Session");
  const featureTitle = featureQuery.feature?.title ?? reply.responderFeatureTitle;
  const openConversation = featureQuery.open;
  const responder = featureTitle
    ? `“${featureTitle}”`
    : featureQuery.isLoading
      ? t("conversation.stream.sessionReplyBlock.loadingConversation", "Loading conversation…")
      : t(
          "conversation.stream.sessionReplyBlock.sessionTitleUnavailable",
          "Session {{sessionId}} (title unavailable)",
          { sessionId: reply.responderSessionId },
        );
  // A message is answered; only a spawned session's own work completes.
  const outcome = sessionReplyOutcome(
    reply.link === "messaged" && reply.status === "completed" ? "waiting" : reply.status,
    t,
  );

  return (
    <SessionReplyCard
      subject={subject}
      outcome={outcome}
      status={reply.status}
      body={reply.body}
      responder={
        openConversation === null ? (
          <span
            title={
              featureQuery.isError
                ? t(
                    "conversation.stream.sessionReplyBlock.conversationTitleCouldNotBeLoaded",
                    "Conversation title could not be loaded",
                  )
                : undefined
            }
          >
            {responder}
          </span>
        ) : (
          <SessionReplyResponderLink
            label={responder}
            onOpen={openConversation}
            title={t("conversation.stream.sessionReplyBlock.openConversation", "Open conversation")}
          />
        )
      }
    />
  );
});
