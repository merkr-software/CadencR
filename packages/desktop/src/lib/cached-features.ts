import {
  getGetFeatureQueryKey,
  getListActiveFeaturesQueryKey,
  getListFeaturesQueryKey,
  getListPinnedFeaturesQueryKey,
  getListProjectsQueryKey,
  getListRecentFeaturesQueryKey,
  type Feature,
  type Project,
} from "@/api/generated";
import { queryClient } from "@/lib/queryClient";

/** What every list of conversations holds of one. */
type CachedFeature = Pick<Feature, "id" | "title" | "project_id">;

/** The lists the sidebar, the palette and the conversation pages keep features in. */
function featureListKeys(): readonly (readonly unknown[])[] {
  return [
    getListFeaturesQueryKey(),
    getListPinnedFeaturesQueryKey(),
    getListActiveFeaturesQueryKey(),
    getListRecentFeaturesQueryKey(),
  ];
}

/** A conversation, read from what is already loaded. */
export function cachedFeature(featureId: number): CachedFeature | undefined {
  // A detail query that failed (a 404 for a deleted conversation) proves nothing,
  // whatever data it held before.
  const detail = queryClient.getQueryState<Feature>(getGetFeatureQueryKey(featureId));
  if (detail?.status === "success" && detail.data?.id === featureId) return detail.data;
  for (const queryKey of featureListKeys()) {
    for (const [, list] of queryClient.getQueriesData<CachedFeature[]>({ queryKey })) {
      // A paged list under the same key is an object, not an array.
      const found = Array.isArray(list) && list.find((feature) => feature.id === featureId);
      if (found) return found;
    }
  }
  return undefined;
}

/** A project, read from what is already loaded. */
export function cachedProject(projectId: number): Project | undefined {
  return queryClient
    .getQueryData<Project[]>(getListProjectsQueryKey())
    ?.find((project) => project.id === projectId);
}
