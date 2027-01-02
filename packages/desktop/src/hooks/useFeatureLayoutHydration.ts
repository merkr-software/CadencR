import { useLayoutEffect } from "react";

import { useGetFeatureSettings, useListLayouts } from "@/api/generated";
import { hydrateFeatureLayout } from "@/lib/feature-layout-hydration";

/**
 * One-shot hydrate of the in-memory `useFeatureLayoutStore` for a feature.
 *
 * The current per-feature layout is persisted in `feature_settings` under
 * `layout_state`. Named rows in `feature_layouts` remain explicit templates.
 * See `hydrateFeatureLayout` for the bootstrap order.
 *
 * Opening a conversation hydrates the same way before the workspace mounts
 * when its settings are already in memory (`hydratePreloadedConversation`), so
 * this effect only does the work for a feature opened without a preload.
 *
 * `hold` (a conversation not started yet) reads everything and hydrates nothing:
 * once it ends, the layout is in place before the next paint.
 */
export function useFeatureLayoutHydration(
  featureId: number,
  options: { enabled?: boolean; hold?: boolean } = {},
): void {
  const enabled = options.enabled ?? true;
  const hold = options.hold ?? false;
  const layoutsQuery = useListLayouts({ query: { enabled } });
  const settingsQuery = useGetFeatureSettings(featureId, { query: { enabled } });

  useLayoutEffect(() => {
    if (!enabled || hold || layoutsQuery.isLoading || settingsQuery.isLoading) return;
    hydrateFeatureLayout(featureId, settingsQuery.data ?? [], layoutsQuery.data);
  }, [
    enabled,
    featureId,
    hold,
    layoutsQuery.isLoading,
    layoutsQuery.data,
    settingsQuery.isLoading,
    settingsQuery.data,
  ]);
}
