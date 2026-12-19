import { useEffect, type ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Loader2, SearchX, TriangleAlert } from "lucide-react";
import { useGetFeatureByUuid } from "@/api/generated";
import { apiErrorCode, apiErrorMessage } from "@/lib/api-errors";
import { navigateToConversation } from "@/lib/conversation-route";
import { useUiTranslation } from "@/lib/i18n/ui";
import { Panel, RetryButton } from "./RemoteMachineState";

/**
 * A machine's link to a conversation that runs on this one (a child another
 * machine's agent started here): opened in its local route, found by its uuid,
 * never as another machine's conversation.
 */
export function SelfConversationRedirect({ uuid }: { uuid: string }): ReactElement {
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  const { data: feature, error, refetch } = useGetFeatureByUuid(uuid, { query: { retry: false } });
  useEffect(() => {
    if (feature)
      navigateToConversation(navigate, feature.project_id, feature.id, { replace: true });
  }, [feature, navigate]);
  if (error && apiErrorCode(error) === "FEATURE_UUID_UNKNOWN") {
    return (
      <Panel
        icon={<SearchX className="size-5" />}
        title={t("mesh.conversation.selfMissing", "This conversation is not on this machine")}
      >
        {t("mesh.conversation.selfMissingHint", "It may have been deleted here.")}
      </Panel>
    );
  }
  // Not an answer that it is missing: this machine's service failed to say.
  if (error) {
    return (
      <Panel
        icon={<TriangleAlert className="size-5" />}
        title={t("mesh.conversation.selfReadFailed", "This conversation could not be opened")}
        action={<RetryButton onRetry={() => void refetch()} />}
      >
        {apiErrorMessage(error, "")}
      </Panel>
    );
  }
  return (
    <Panel
      icon={<Loader2 className="size-5 animate-spin" />}
      title={t("mesh.conversation.openingHere", "Opening this conversation…")}
    />
  );
}
