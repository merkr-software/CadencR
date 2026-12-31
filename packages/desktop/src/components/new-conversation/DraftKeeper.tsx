import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSetFeatureSetting } from "@/api/generated";
import { useComposerContext, useComposerDraftText } from "@/components/composer/ComposerContext";
import { useWorkspaceActivity, whileActive } from "@/components/workspace-pool/workspace-activity";
import type { ProvisionalConversation } from "@/hooks/useProvisionalConversation";
import { toastError } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cancelDiscard, discardWhenLeft } from "@/lib/provisional/leave";
import { DRAFT_EXTRAS_KEY } from "@/lib/provisional/queries";
import { isFeatureDeleted } from "@/lib/saved-feature";
import { useComposerContextItems } from "@/stores/composer-context-store";

/**
 * Keeps the drafts true to the composer: an excerpt alone makes a draft, as an
 * image does, and a screen left with nothing in it goes away.
 */
export function DraftKeeper({ conversation }: { conversation: ProvisionalConversation }): null {
  const { featureId, composerKey, attachments } = useComposerContext();
  const text = useComposerDraftText();
  const context = useComposerContextItems(composerKey);
  const isEmpty = text.trim() === "" && context.length === 0 && attachments.items.length === 0;
  useSavedExtras(featureId, context.length > 0);
  useDiscardWhenLeft(conversation.isPane ? undefined : featureId, isEmpty);
  return null;
}

/**
 * Tell the service, which stores the text and the files. What another device holds is
 * its own to clear: nothing is written until something was held here.
 */
function useSavedExtras(featureId: number | undefined, hasExtras: boolean): void {
  const { t } = useUiTranslation();
  const { mutateAsync } = useSetFeatureSetting();
  const saved = useRef(false);
  useEffect(() => {
    if (featureId === undefined || saved.current === hasExtras) return;
    saved.current = hasExtras;
    const value = hasExtras ? "true" : "";
    mutateAsync({ id: featureId, data: { key: DRAFT_EXTRAS_KEY, value } }).catch((error) => {
      if (isFeatureDeleted(featureId)) return;
      toastError(
        error,
        t("conversation.newConversation.draftNotSaved", "Couldn't add this conversation to Drafts"),
        { featureId },
      );
    });
  }, [featureId, hasExtras, mutateAsync, t]);
}

function useDiscardWhenLeft(featureId: number | undefined, isEmpty: boolean): void {
  const activity = useWorkspaceActivity();
  const client = useQueryClient();
  const latest = useRef(isEmpty);
  useEffect(() => {
    latest.current = isEmpty;
  }, [isEmpty]);
  useEffect(() => {
    if (featureId === undefined) return undefined;
    return whileActive(activity, () => {
      cancelDiscard(featureId);
      return () => {
        if (latest.current) discardWhenLeft(client, featureId);
      };
    });
  }, [activity, client, featureId]);
}
