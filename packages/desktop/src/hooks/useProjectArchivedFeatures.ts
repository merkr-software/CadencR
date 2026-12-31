import { useEffect, useMemo } from "react";
import {
  useGetArchivedFeatureCount,
  useGetFeature,
  useListFeatures,
  type Feature,
  type FeatureStatus,
} from "@/api/generated";
import { useSidebarCollapsed } from "@/components/SidebarContext";
import { useArchivedSectionOpen } from "@/hooks/useArchivedSectionOpen";
import { toastError } from "@/lib/api-errors";
import { translateUi } from "@/lib/i18n/ui";

const ARCHIVED_STATUS: FeatureStatus = "archived";

interface UseProjectArchivedFeaturesArgs {
  projectId: number;
  activeFeatureId: number | null;
  listedFeatures: readonly Feature[];
  listedLoaded: boolean;
  isFiltering: boolean;
}

export interface ProjectArchivedFeaturesState {
  activeFeature: Feature | undefined;
  archivedCount: number;
  archivedFeatures: readonly Feature[];
  isArchivedLoading: boolean;
  archivedError: unknown;
  refetchArchived: () => void;
  showArchived: boolean;
  toggleArchived: () => void;
}

/**
 * Keeps archived conversations out of the initial project feature fetch:
 * renders the collapsed "Archived · N" trigger from the lightweight count
 * endpoint and loads the archived rows only once the section opens (or when
 * the active conversation is itself archived). Both queries pause while the
 * sidebar is hidden (collapsed on desktop or closed drawer on phone).
 */
export function useProjectArchivedFeatures({
  projectId,
  activeFeatureId,
  listedFeatures,
  listedLoaded,
  isFiltering,
}: UseProjectArchivedFeaturesArgs): ProjectArchivedFeaturesState {
  const { collapsed } = useSidebarCollapsed();
  const activeFromListed = useMemo(
    () => listedFeatures.find((feature) => feature.id === activeFeatureId),
    [activeFeatureId, listedFeatures],
  );
  const activeDetailQuery = useGetFeature(activeFeatureId ?? 0, {
    query: { enabled: listedLoaded && activeFeatureId != null && activeFromListed == null },
  });
  const activeFeature =
    activeFromListed ??
    (activeDetailQuery.data?.project_id === projectId ? activeDetailQuery.data : undefined);

  const { showArchived, toggleArchived } = useArchivedSectionOpen(projectId, activeFeature);
  const archivedCountQuery = useGetArchivedFeatureCount(
    { project_id: projectId },
    { query: { enabled: !collapsed && !isFiltering && !showArchived } },
  );
  const archivedQuery = useListFeatures(
    { project_id: projectId, archived_only: true },
    { query: { enabled: !collapsed && showArchived && !isFiltering } },
  );

  useEffect(() => {
    if (!archivedCountQuery.error) return;
    toastError(
      archivedCountQuery.error,
      translateUi("sidebar.fold.archivedCountFailed", "Failed to load archived conversation count"),
      { projectId },
    );
  }, [archivedCountQuery.error, projectId]);

  const inlineArchived = useMemo(
    () => listedFeatures.filter((feature) => feature.status === ARCHIVED_STATUS),
    [listedFeatures],
  );
  const archivedFeatures = useMemo(() => {
    if (isFiltering || !showArchived) return [];
    const source = archivedQuery.data ?? inlineArchived;
    return source.filter((feature) => feature.status === ARCHIVED_STATUS);
  }, [archivedQuery.data, inlineArchived, isFiltering, showArchived]);

  const archivedCount = isFiltering
    ? 0
    : showArchived && archivedQuery.data !== undefined
      ? archivedFeatures.length
      : archivedCountQuery.data !== undefined
        ? archivedCountQuery.data.count
        : inlineArchived.length;

  const isArchivedLoading =
    showArchived &&
    !isFiltering &&
    (Boolean(archivedQuery.isPending) || Boolean(archivedQuery.isFetching)) &&
    archivedFeatures.length === 0;
  const archivedError = showArchived && !isFiltering ? (archivedQuery.error ?? null) : null;

  return {
    activeFeature,
    archivedCount,
    archivedFeatures,
    isArchivedLoading,
    archivedError,
    refetchArchived: () => {
      void archivedQuery.refetch?.();
    },
    showArchived,
    toggleArchived,
  };
}
