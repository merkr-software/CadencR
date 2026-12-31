import type { useNavigate } from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import { composerKeyFor, useComposerContextStore } from "@/stores/composer-context-store";
import { usePreparedConversationStore } from "@/stores/prepared-conversation-store";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { navigateToConversation } from "@/lib/conversation-route";
import { getDockedSidebarSnapshot, getPhoneShellSnapshot } from "@/lib/form-factor";
import { forgetFeatureProject } from "@/lib/plugin-tabs/feature-projects";
import { noteFeatureDeleted } from "@/lib/saved-feature";
import { wsSessionIdFromFeature } from "@/lib/ws-session-id";
import {
  FeatureStatus,
  getGetFeatureQueryKey,
  getListActiveFeaturesQueryKey,
  getListFeatureDraftsQueryKey,
  getListFeaturesQueryKey,
  getListPinnedFeaturesQueryKey,
  getListRecentFeaturesQueryKey,
  type Feature,
} from "@/api/generated";

type NavigateFn = ReturnType<typeof useNavigate>;

export function closeFeatureSession(featureId: number): void {
  useWsSessionStore.getState().disconnect(wsSessionIdFromFeature(featureId));
}

/**
 * A deleted conversation leaves every cached list that holds it (the project
 * lists, pinned, active, recent, the drafts) and its own feature query, so nothing reads it
 * as existing (`conversationRoute`), nor writes to it (`isFeatureDeleted`).
 */
export function removeFeatureFromCachedLists(queryClient: QueryClient, featureId: number): void {
  noteFeatureDeleted(featureId);
  const listKeys = [
    getListFeaturesQueryKey(),
    getListPinnedFeaturesQueryKey(),
    getListActiveFeaturesQueryKey(),
    getListRecentFeaturesQueryKey(),
    getListFeatureDraftsQueryKey(),
  ];
  for (const queryKey of listKeys) {
    queryClient.setQueriesData<Array<{ id: number }>>({ queryKey }, (old) =>
      removeFeatureFromList(old, featureId),
    );
  }
  queryClient.removeQueries({ queryKey: getGetFeatureQueryKey(featureId), exact: true });
}

/**
 * Drops all this computer holds of a deleted conversation, wherever it was
 * deleted from: its cached rows, its live session, what its composer had
 * attached (a ticket can weigh 64 KB of localStorage). Refreshing the lists
 * and leaving the conversation stay with the caller.
 */
export function forgetDeletedFeature(queryClient: QueryClient, featureId: number): void {
  removeFeatureFromCachedLists(queryClient, featureId);
  closeFeatureSession(featureId);
  forgetFeatureProject(featureId);
  useComposerContextStore.getState().clear(composerKeyFor(featureId));
  usePreparedConversationStore.getState().forget(featureId);
}

export function archiveFeaturesInCachedLists(
  queryClient: QueryClient,
  featureIds: readonly number[],
): void {
  const archivedIds = new Set(featureIds);
  queryClient.setQueriesData<Feature[]>({ queryKey: getListFeaturesQueryKey() }, (old) =>
    archiveFeaturesInList(old, archivedIds),
  );
}

/** The service reported `featureId` archived (`app/archive_cleanup` updates the cached lists). */
export function isArchivedInCachedLists(queryClient: QueryClient, featureId: number): boolean {
  return queryClient
    .getQueriesData<Feature[] | object>({ queryKey: getListFeaturesQueryKey() })
    .some(
      ([, data]) =>
        Array.isArray(data) &&
        data.some(
          (feature: Feature) =>
            feature.id === featureId && feature.status === FeatureStatus.archived,
        ),
    );
}

function removeFeatureFromList(
  old: Array<{ id: number }> | undefined,
  featureId: number,
): Array<{ id: number }> | undefined {
  if (!Array.isArray(old) || !old.some((feature) => feature.id === featureId)) return old;
  return old.filter((feature) => feature.id !== featureId);
}

function archiveFeaturesInList(
  old: Feature[] | undefined,
  archivedIds: ReadonlySet<number>,
): Feature[] | undefined {
  if (!Array.isArray(old)) return old;
  let changed = false;
  const next = old.map((feature) => {
    if (!archivedIds.has(feature.id) || feature.status === FeatureStatus.archived) return feature;
    changed = true;
    return { ...feature, status: FeatureStatus.archived };
  });
  return changed ? next : old;
}

export function adjacentFeatureOutsideIds(
  features: readonly Feature[],
  featureId: number,
  excludedIds: ReadonlySet<number>,
): Feature | undefined {
  const index = features.findIndex((feature) => feature.id === featureId);
  if (index < 0) return features.find((feature) => !excludedIds.has(feature.id));
  for (let distance = 1; distance < features.length; distance += 1) {
    const after = features[index + distance];
    if (after && !excludedIds.has(after.id)) return after;
    const before = features[index - distance];
    if (before && !excludedIds.has(before.id)) return before;
  }
  return undefined;
}

export function archiveNavigationTarget(
  features: readonly Feature[],
  activeFeatureId: number | null,
  archivedIds: ReadonlySet<number>,
): Feature | null | undefined {
  if (activeFeatureId == null || !archivedIds.has(activeFeatureId)) return undefined;
  return adjacentFeatureOutsideIds(features, activeFeatureId, archivedIds) ?? null;
}

export function adjacentFeature(
  features: readonly Feature[],
  featureId: number,
): Feature | undefined {
  const index = features.findIndex((feature) => feature.id === featureId);
  return features[index + 1] ?? features[index - 1];
}

/**
 * Leaves the open conversation once it is archived or deleted. On desktop its
 * neighbour opens, or the project's home screen when none remains. With the
 * sidebar as the phone's drawer the user goes back to the list (`#/`):
 * opening a neighbour would close the drawer they are sorting, and mark a
 * conversation they did not pick as read.
 */
export function leaveConversation(
  navigate: NavigateFn,
  projectId: number,
  neighbourId: number | null | undefined,
): void {
  if (getPhoneShellSnapshot() && !getDockedSidebarSnapshot()) {
    void navigate({ to: "/" });
    return;
  }
  navigateToFeatureIdOrHome(navigate, projectId, neighbourId);
}

/** Open a conversation (`navigateToConversation`), or the project's home screen when none remains. */
export function navigateToFeatureIdOrHome(
  navigate: NavigateFn,
  projectId: number,
  featureId: number | null | undefined,
): void {
  if (featureId == null) {
    void navigate(projectId > 0 ? { to: "/", search: { projectId } } : { to: "/" });
    return;
  }
  navigateToConversation(navigate, projectId, featureId);
}
