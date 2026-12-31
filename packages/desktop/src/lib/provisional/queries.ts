/**
 * What this client caches of conversations not started yet: a real
 * conversation the lists leave out, which only the drafts and its own screen
 * show (`FeatureStatus.provisional`).
 */
import type { QueryClient } from "@tanstack/react-query";
import {
  createFeature,
  FeatureStatus,
  getGetFeatureQueryKey,
  getGetFeatureQueryOptions,
  getGetFeatureSettingsQueryKey,
  getListFeatureDraftsQueryKey,
  type CreateFeatureRequest,
  type Feature,
  type FeatureDraft,
} from "@/api/generated";

export function refreshDrafts(client: QueryClient): Promise<void> {
  return client.invalidateQueries({ queryKey: getListFeatureDraftsQueryKey() });
}

/** Conversation setting: its composer holds something only its device knows. */
export const DRAFT_EXTRAS_KEY = "draft_extras";

/** Whether what is cached says the conversation has not started, without a request. */
export function isKnownProvisional(client: QueryClient, featureId: number): boolean {
  const feature = client.getQueryData<Feature>(getGetFeatureQueryKey(featureId));
  return feature
    ? feature.status === FeatureStatus.provisional
    : lookupDraft(client, featureId) !== undefined;
}

/** A draft's row in the loaded list, without a request. */
export function lookupDraft(client: QueryClient, featureId: number): FeatureDraft | undefined {
  return client
    .getQueryData<FeatureDraft[]>(getListFeatureDraftsQueryKey())
    ?.find((draft) => draft.id === featureId);
}

/**
 * Its project changed. Its settings first: the screen follows the record, and
 * must not open the new project with the branch chosen for the previous one.
 */
export async function refreshAfterProjectChange(
  client: QueryClient,
  featureId: number,
): Promise<void> {
  await client.invalidateQueries({ queryKey: getGetFeatureSettingsQueryKey(featureId) });
  await Promise.all([
    client.invalidateQueries({ queryKey: getGetFeatureQueryKey(featureId) }),
    refreshDrafts(client),
  ]);
}

/** Open a new conversation proposing a project, and read it: its screen knows its stage at once. */
export async function createProvisional(
  client: QueryClient,
  choice: Pick<CreateFeatureRequest, "project_id" | "worktree_mode" | "reuse_branch">,
): Promise<Feature> {
  const { id } = await createFeature({ ...choice, type: "ws-session", provisional: true });
  return loadFeature(client, id);
}

/** Asks the service: what is cached may be from before the conversation started. */
export function loadFeature(client: QueryClient, featureId: number): Promise<Feature> {
  return client.fetchQuery({ ...getGetFeatureQueryOptions(featureId), staleTime: 0 });
}
