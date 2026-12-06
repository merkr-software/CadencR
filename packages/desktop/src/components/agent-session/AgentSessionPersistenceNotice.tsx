import { useUiTranslation } from "@/lib/i18n/ui";
import { memo } from "react";
import { TriangleAlert } from "lucide-react";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { ConversationNotice } from "./ConversationNotice";

/** Outside the virtualized transcript so an unsaved-output warning stays visible. */
export const AgentSessionPersistenceNotice = memo(function AgentSessionPersistenceNotice({
  sessionId,
}: {
  sessionId: string | undefined;
}) {
  const { t } = useUiTranslation();
  const persistence = useWsSessionStore((state) =>
    sessionId ? state.sessions[sessionId]?.persistenceStatus : null,
  );
  if (!persistence || persistence.status === "recovered") return null;

  return (
    <ConversationNotice
      role="alert"
      icon={TriangleAlert}
      title={
        persistence.status === "failed"
          ? t(
              "conversation.stream.agentSessionPersistenceNotice.conversationHistoryIncomplete",
              "Conversation history incomplete",
            )
          : t(
              "conversation.stream.agentSessionPersistenceNotice.savingInterrupted",
              "Saving interrupted",
            )
      }
    >
      {persistence.message}
    </ConversationNotice>
  );
});
