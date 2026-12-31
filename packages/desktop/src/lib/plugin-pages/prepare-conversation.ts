import type { PrepareConversationParams } from "@cadencr/tab-sdk/protocol";
import type { QueryClient } from "@tanstack/react-query";
import type { useNavigate } from "@tanstack/react-router";

import {
  deleteFeature,
  getFeature,
  linkForgeConversation,
  setFeatureSetting,
} from "@/api/generated";
import { forgetDeletedFeature } from "@/components/project-feature-navigation";
import { FEATURE_DRAFT_KEY } from "@/hooks/usePromptDraft";
import { apiErrorCode } from "@/lib/api-errors";
import { navigateToConversation } from "@/lib/conversation-route";
import { invalidateFeatureLists } from "@/lib/featureUpdated";
import { errorFromAxios } from "@/lib/plugin-tabs/broker-errors";
import type { PluginIdentity } from "@/lib/plugin-tabs/broker-runtime";
import { createProvisional, DRAFT_EXTRAS_KEY, refreshDrafts } from "@/lib/provisional/queries";
import { composerKeyFor, useComposerContextStore } from "@/stores/composer-context-store";
import { usePreparedConversationStore } from "@/stores/prepared-conversation-store";

import { externalTicketContext } from "./external-ticket";

interface AppHandles {
  navigate: ReturnType<typeof useNavigate>;
  queryClient: QueryClient;
}

/**
 * Remove the conversation and everything this computer kept for it, unless a
 * prompt was sent in it: the service decides, so Send wins over a Cancel that
 * comes just after, from this window or another device.
 */
export async function discardPreparedConversation(
  { queryClient }: Pick<AppHandles, "queryClient">,
  featureId: number,
  projectId: number,
): Promise<"removed" | "in-use"> {
  try {
    await deleteFeature(featureId, { only_unused: true });
  } catch (error) {
    if (apiErrorCode(error) !== "FEATURE_IN_USE") throw error;
    usePreparedConversationStore.getState().forget(featureId);
    return "in-use";
  }
  forgetDeletedFeature(queryClient, featureId);
  await invalidateFeatureLists(queryClient, projectId);
  return "removed";
}

/**
 * `conversations.prepare` (docs/CUSTOM_TABS.md §11.2): a new conversation with
 * its draft saved and the ticket in its context tray, then on screen, in Drafts.
 * It proposes the project: the user may pick another before sending, which is
 * their own action; the composer offers Cancel until then. A failure
 * half way removes what was created.
 */
export async function prepareConversation(
  app: AppHandles,
  plugin: PluginIdentity,
  { projectId, draft, ticket, about }: PrepareConversationParams,
): Promise<void> {
  try {
    const feature = await createProvisional(app.queryClient, { project_id: projectId });
    try {
      if (about) await linkForgeConversation({ feature_id: feature.id, ...about });
      if (draft?.trim()) {
        await setFeatureSetting(feature.id, { key: FEATURE_DRAFT_KEY, value: draft });
      }
      if (ticket) {
        // Only this computer holds the ticket: the draft it makes is said apart.
        await setFeatureSetting(feature.id, { key: DRAFT_EXTRAS_KEY, value: "true" });
        useComposerContextStore
          .getState()
          .add(composerKeyFor(feature.id), externalTicketContext(plugin.name, ticket));
      }
      usePreparedConversationStore
        .getState()
        .add(feature.id, { pluginId: plugin.id, pageName: plugin.name, projectId });
    } catch (error) {
      await discardPreparedConversation(app, feature.id, projectId);
      throw error;
    }
    void refreshDrafts(app.queryClient);
    navigateToConversation(app.navigate, projectId, feature.id, { featureKnown: true });
  } catch (error) {
    throw errorFromAxios(error);
  }
}

/** `conversations.open`: the feature says which project it is in, or that it is gone. */
export async function openConversation(
  navigate: AppHandles["navigate"],
  featureId: number,
): Promise<void> {
  try {
    const feature = await getFeature(featureId);
    navigateToConversation(navigate, feature.project_id, feature.id, { featureKnown: true });
  } catch (error) {
    throw errorFromAxios(error);
  }
}
