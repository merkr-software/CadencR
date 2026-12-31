import { useCallback, useEffect, useState, type ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";
import { toast } from "@/lib/toast";

import { Button } from "@/components/ui/button";
import { toastError } from "@/lib/api-errors";
import { UiTrans, useUiTranslation } from "@/lib/i18n/ui";
import { discardPreparedConversation } from "@/lib/plugin-pages/prepare-conversation";
import {
  usePreparedConversationStore,
  type PreparedConversation,
} from "@/stores/prepared-conversation-store";
import { useWsSessionStore } from "@/stores/ws-session-store";

import { useComposerContext } from "./ComposerContext";

/**
 * Says that a page filled this composer in and that nothing was sent, with the
 * way back: Cancel removes the conversation and returns to the page. Gone with
 * the first message; only hidden while the history is unknown (not loaded, or
 * failed to load), which says nothing about whether one was sent.
 */
export function PreparedConversationNotice(): ReactElement | null {
  const { featureId, isFirstPrompt, wsSessionId } = useComposerContext();
  const prepared = usePreparedConversationStore((state) =>
    featureId === undefined ? undefined : state.records[featureId],
  );
  const hasMessages = useWsSessionStore(
    (state) => wsSessionId !== undefined && (state.sessions[wsSessionId]?.blocks.length ?? 0) > 0,
  );
  const sent = prepared !== undefined && hasMessages;
  useEffect(() => {
    if (sent && featureId !== undefined) usePreparedConversationStore.getState().forget(featureId);
  }, [featureId, sent]);
  if (!prepared || !isFirstPrompt || sent || featureId === undefined) return null;
  return <Notice featureId={featureId} prepared={prepared} />;
}

function Notice({
  featureId,
  prepared,
}: {
  featureId: number;
  prepared: PreparedConversation;
}): ReactElement {
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [cancelling, setCancelling] = useState(false);
  const { pluginId, pageName, projectId } = prepared;
  const cancel = useCallback(() => {
    setCancelling(true);
    discardPreparedConversation({ queryClient }, featureId, projectId).then(
      (outcome) => {
        if (outcome === "removed")
          void navigate({ to: "/pages/$pluginId", params: { pluginId }, replace: true });
        else
          toast.info(
            t(
              "customPages.prepared.inUse",
              "This conversation was kept: a message was already sent in it.",
            ),
          );
      },
      (error: unknown) => {
        setCancelling(false);
        toastError(
          error,
          t("customPages.prepared.cancelError", "The conversation could not be removed"),
          { projectId, featureId },
        );
      },
    );
  }, [featureId, navigate, pluginId, projectId, queryClient, t]);
  return (
    <div
      data-prepared-conversation
      className="flex w-full items-center gap-2 text-[12px] text-muted-foreground"
    >
      <span className="min-w-0 flex-1">
        <UiTrans
          i18nKey="customPages.prepared.notice"
          defaults="Prepared from <page>{{page}}</page>. Nothing is sent until you send it."
          values={{ page: pageName }}
          components={{ page: <span className="font-medium text-foreground" /> }}
        />
      </span>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        disabled={cancelling}
        onClick={(event) => {
          event.stopPropagation();
          cancel();
        }}
      >
        {cancelling && <Loader2Icon className="animate-spin" aria-hidden />}
        {t("common.cancel", "Cancel")}
      </Button>
    </div>
  );
}
