import { translateUi } from "@/lib/i18n/ui";
import { toast } from "@/lib/toast";

import type { FeatureLayout, FeatureSetting } from "@/api/generated";
import {
  LAYOUT_STATE_KEY,
  parseLayoutState,
  parseLayoutWithAdded,
  type FeatureLayoutState,
} from "@/stores/feature-layout-schema";
import {
  defaultLayoutState,
  useFeatureLayoutStore,
  withHomeBeside,
} from "@/stores/feature-layout-store";

/**
 * A feature's own layout. Before Home existed the default was a single pane,
 * and a click on a tab was enough to save it: such a layout is not an
 * arrangement the user made, so it moves to today's default and keeps its tabs,
 * the one in front included. Splits, a layout the user named, and a single pane
 * saved since then stay as they are; so does every single pane of a user whose
 * default is a layout of their own, or may be: `layouts` could not be read.
 */
function parseFeatureLayout(
  value: string,
  layouts: readonly FeatureLayout[] | undefined,
): FeatureLayoutState | null {
  const parsed = parseLayoutWithAdded(value);
  if (!parsed) return null;
  const { state, added } = parsed;
  const isFormerDefault =
    added.includes("home") &&
    state.splitRoot.type === "leaf" &&
    state.appliedLayoutId === null &&
    layouts?.some((layout) => layout.is_default) === false;
  return isFormerDefault ? withHomeBeside(state) : state;
}

/**
 * The layout a feature starts on, the first time it is seen in the session:
 *  1. Feature-specific `layout_state` (see `parseFeatureLayout`).
 *  2. Workspace default layout (the saved layout flagged `is_default`).
 *  3. The app's own default: the agent, and Home beside it.
 */
function resolveInitialLayout(
  featureId: number,
  settings: readonly FeatureSetting[],
  layouts: readonly FeatureLayout[] | undefined,
): FeatureLayoutState {
  const savedCurrent = settings.find((setting) => setting.key === LAYOUT_STATE_KEY);
  if (savedCurrent) {
    const parsed = parseFeatureLayout(savedCurrent.value, layouts);
    if (parsed) return parsed;
    toast.error(
      translateUi(
        "workspace.tools.featureLayoutHydration.savedFeatureLayoutIsMalformedAndWas",
        "Saved feature layout is malformed and was skipped.",
      ),
      { scope: { featureId } },
    );
  }
  const defaultLayout = layouts?.find((layout) => layout.is_default);
  if (defaultLayout) {
    const parsed = parseLayoutState(defaultLayout.config);
    if (parsed) return { ...parsed, appliedLayoutId: defaultLayout.id };
    toast.error(
      translateUi(
        "workspace.tools.featureLayoutHydration.defaultMalformed",
        'Default layout "{{name}}" is malformed and was skipped.',
        { name: defaultLayout.name },
      ),
      { scope: { featureId } },
    );
  }
  return defaultLayoutState();
}

/**
 * One-shot hydrate of the in-memory layout store for a feature. A feature that
 * already has state in the store (visited this session) keeps it: the in-memory
 * state is the source of truth. `layouts` is undefined when they could not be read.
 */
export function hydrateFeatureLayout(
  featureId: number,
  settings: readonly FeatureSetting[],
  layouts: readonly FeatureLayout[] | undefined,
): void {
  const store = useFeatureLayoutStore.getState();
  if (store.features[featureId]) return;
  store.setState(featureId, resolveInitialLayout(featureId, settings, layouts));
}
