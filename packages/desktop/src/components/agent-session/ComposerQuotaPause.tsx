import { useEffect, type ReactElement } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetQuotaPauseQueryKey, useGetQuotaPause } from "@/api/generated";
import { StackUnread } from "@/components/composer/StackUnread";
import { QuotaPauseCard } from "@/components/quota/QuotaPauseCard";
import { useSettledWorkspaceActive } from "@/components/workspace-pool/workspace-activity";
import { useUiTranslation } from "@/lib/i18n/ui";

/** The offer to resume this conversation once the limit that stopped it resets. */
export function ComposerQuotaPause({
  featureId,
  isAgentWorking,
}: {
  featureId: number | undefined;
  isAgentWorking: boolean;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const active = useSettledWorkspaceActive();
  const client = useQueryClient();
  const pause = useGetQuotaPause(featureId ?? 0, {
    query: { enabled: active && featureId != null && !isAgentWorking },
  });
  // The service withdraws the offer when a prompt is sent: forget the one read
  // before this turn, so its end can't show it again for a moment.
  useEffect(() => {
    if (!isAgentWorking || featureId == null) return;
    void client.resetQueries({ queryKey: getGetQuotaPauseQueryKey(featureId) });
  }, [client, featureId, isAgentWorking]);
  if (isAgentWorking) return null;
  if (pause.data) return <QuotaPauseCard pause={pause.data} />;
  // A retry clears the error before it has an answer: keep saying it until then.
  return pause.data === undefined && pause.errorUpdateCount > 0 ? (
    <StackUnread
      label={t(
        "quota.pause.checkFailed",
        "Couldn't check whether a usage limit stopped this conversation.",
      )}
      retrying={pause.isFetching}
      onRetry={() => void pause.refetch()}
    />
  ) : null;
}
